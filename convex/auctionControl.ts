// convex/auctionControl.ts - Auction rooms: create, start, pause, resume and restart.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { ConvexError, v } from "convex/values";
import { logAdminAction, OWNER_ONLY, requireTournamentRole, RUN_AUCTION } from "./auth";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { takeSnapshot } from "./snapshots";
import { goLive, loadRoomForStaff, loadUnmergedSolos } from "./auctionLifecycle";
import { unmergedSolosMessage } from "./coupleEntries";
import { assertFitsOneTransaction, inChunks } from "./batch";
import { confirmsTournamentName } from "./validation";
import { bidTimerSeconds, teamPurseTotal } from "./bidRules";
import { mutationDef } from "./functionDefs";

/**
 * Create a new auction room for a tournament.
 *
 * Every client flow (resume, restart, viewer links) assumes exactly one room
 * per tournament and always resolves to auctionRooms[0] — restarting reuses
 * the same room rather than creating another. Enforce that invariant
 * server-side (not just in the UI) so two admins racing to create a room at
 * the same time can't both succeed and leave a second, unreachable room.
 */
export const createAuctionRoom = mutationDef({
  args: {
    tournamentId: v.id("tournaments"),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const existing = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .first();
    if (existing) {
      throw new ConvexError("An auction room already exists for this tournament");
    }

    const tournament = await ctx.db.get(args.tournamentId);
    const auctionRoomId = await ctx.db.insert("auctionRooms", {
      tournamentId: args.tournamentId,
      name: args.name,
      status: "waiting",
      tournamentHidden: tournament?.isActive === false ? true : undefined,
      createdBy: user._id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    return auctionRoomId;
  },
});

/** Start the auction — sets status to "live" and marks tournament as "active". */
export const startAuction = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (auctionRoom.status === "live") {
      return { success: true, message: "Auction already live" };
    }

    if (auctionRoom.status === "completed") {
      return { success: false, reason: "Auction has already completed" };
    }

    // The state the auction starts from, so the day can always be rewound.
    if (auctionRoom.status === "waiting") {
      const solosLeft = unmergedSolosMessage(await loadUnmergedSolos(ctx, auctionRoom.tournamentId));
      if (solosLeft) return { success: false, reason: solosLeft };
      await takeSnapshot(ctx, auctionRoom.tournamentId, "before start_auction", admin._id);
    }
    await goLive(ctx, auctionRoom);

    return { success: true };
  },
});

/** Pause the auction — captures remaining timer so resume can restore it. */
export const pauseAuction = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (auctionRoom.status === "paused") {
      return { success: true, alreadyPaused: true };
    }
    // Only live -> paused. Pausing a waiting or completed room would let
    // resumeAuction put it live (a finished auction back on air).
    if (auctionRoom.status !== "live") {
      return { success: false, reason: "Auction is not live" };
    }

    let remainingTime = 0;
    if (auctionRoom.bidTimerEndsAt) {
      remainingTime = Math.max(
        0,
        Math.ceil((auctionRoom.bidTimerEndsAt - Date.now()) / 1000),
      );
    }

    const now = Date.now();
    await Promise.all([
      ctx.db.patch(args.auctionRoomId, {
        status: "paused",
        pausedTimeRemaining: remainingTime,
        bidTimerEndsAt: undefined,
        updatedAt: now,
      }),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "auction_paused",
        data: { remainingTime },
        timestamp: now,
      }),
      logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "pause_auction",
        targetType: "auction",
        targetId: args.auctionRoomId,
        previousData: { status: auctionRoom.status },
        newData: { status: "paused", remainingTime },
        tournamentId: auctionRoom.tournamentId,
        auctionRoomId: args.auctionRoomId,
      }),
    ]);

    return { success: true, remainingTime };
  },
});

/**
 * Resume a paused auction. Restores the timer to the captured `pausedTimeRemaining`
 * or falls back to the tournament default if no pause time was saved.
 */
export const resumeAuction = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (auctionRoom.status === "live") {
      return { success: true, alreadyLive: true };
    }

    if (auctionRoom.status !== "paused") {
      return { success: false, reason: "Auction is not paused" };
    }

    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const now = Date.now();
    const timerDuration = auctionRoom.pausedTimeRemaining
      ? auctionRoom.pausedTimeRemaining * 1000
      : bidTimerSeconds(tournament.settings) * 1000;

    const updates: Record<string, unknown> = {
      status: "live",
      pausedTimeRemaining: undefined,
      updatedAt: now,
    };

    // timerDuration is 0 only when the timer is off: then no countdown resumes.
    if (auctionRoom.currentPlayerId && timerDuration > 0) {
      updates.bidTimerEndsAt = now + timerDuration;
    }

    await Promise.all([
      ctx.db.patch(args.auctionRoomId, updates),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "auction_resumed",
        data: {},
        timestamp: now,
      }),
      logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "resume_auction",
        targetType: "auction",
        targetId: args.auctionRoomId,
        previousData: { status: auctionRoom.status },
        newData: { status: "live" },
        tournamentId: auctionRoom.tournamentId,
        auctionRoomId: args.auctionRoomId,
      }),
    ]);

    return { success: true };
  },
});

/**
 * Restart auction - reset all players, teams, and auction state (owners only).
 * Never while the room is live (pause first), only with the tournament name
 * typed, and always after a snapshot of everything it is about to wipe
 * (AUDIT 2026-10 P0-3).
 */
export const restartAuction = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    confirmName: v.string(),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, OWNER_ONLY);

    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    if (auctionRoom.status === "live") {
      throw new ConvexError("Pause the auction before restarting it");
    }
    if (!confirmsTournamentName(args.confirmName, tournament.name)) {
      throw new ConvexError(`Type the tournament name (${tournament.name}) to confirm the restart`);
    }
    const now = Date.now();
    const basePurse = tournament.settings.basePurse;

    // Get all related data
    const [players, teams, liveBids, bids, events] = await Promise.all([
      ctx.db
        .query("players")
        .withIndex("by_tournament", (q) =>
          q.eq("tournamentId", auctionRoom.tournamentId),
        )
        .collect(),
      ctx.db
        .query("teams")
        .withIndex("by_tournament", (q) =>
          q.eq("tournamentId", auctionRoom.tournamentId),
        )
        .collect(),
      ctx.db
        .query("liveBids")
        .withIndex("by_room", (q) => q.eq("auctionRoomId", args.auctionRoomId))
        .collect(),
      ctx.db
        .query("bids")
        .withIndex("by_auction_room", (q) =>
          q.eq("auctionRoomId", args.auctionRoomId),
        )
        .collect(),
      ctx.db
        .query("auctionEvents")
        .withIndex("by_room_timestamp", (q) =>
          q.eq("auctionRoomId", args.auctionRoomId),
        )
        .collect(),
    ]);

    // Refuse before the snapshot rather than fail part-way (PERF-004).
    assertFitsOneTransaction(
      players.length + teams.length + liveBids.length + bids.length + events.length,
      "restart",
    );
    const snapshotId = await takeSnapshot(
      ctx,
      auctionRoom.tournamentId,
      "before restart_auction",
      admin._id,
    );

    // Reset the room and tournament first (fast, always-two ops).
    await Promise.all([
      ctx.db.patch(args.auctionRoomId, {
        status: "waiting",
        currentPlayerId: undefined,
        bidTimerEndsAt: undefined,
        pausedTimeRemaining: undefined,
        auctionPhase: "main",
        roundNumber: 1,
        unsoldRoundTotal: undefined,
        unsoldQueue: undefined,
        unsoldCursor: undefined,
        roundStalled: undefined,
        currentSetId: undefined,
        updatedAt: now,
      }),
      ctx.db.patch(auctionRoom.tournamentId, {
        status: "active",
        updatedAt: now,
      }),
    ]);

    // Reset players, teams, and delete records in bounded batches.
    await inChunks(
      players.map(
        (player) => () =>
          ctx.db.patch(player._id, {
            auctionStatus: "pending",
            soldPrice: undefined,
            teamId: undefined,
            updatedAt: now,
          }),
      ),
    );

    await inChunks(
      teams.map(
        (team) => () =>
          ctx.db.patch(team._id, {
            // Admin adjustments (penalties, top-ups) are kept across a restart.
            purseRemaining: teamPurseTotal(basePurse, team),
            purseSpent: 0,
            updatedAt: now,
          }),
      ),
    );

    await inChunks([
      ...liveBids.map((bid) => () => ctx.db.delete(bid._id)),
      ...bids.map((bid) => () => ctx.db.delete(bid._id)),
      ...events.map((event) => () => ctx.db.delete(event._id)),
    ]);

    // All players are back to "pending" — recompute counts from scratch.
    await syncTournamentAuctionCounts(ctx, auctionRoom.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "restart_auction",
      targetType: "auction",
      targetId: args.auctionRoomId,
      previousData: {
        status: auctionRoom.status,
        soldPlayers: players.filter((p) => p.auctionStatus === "sold").length,
        teamPurses: teams.map((t) => ({
          teamId: t._id,
          purseRemaining: t.purseRemaining,
          purseSpent: t.purseSpent,
        })),
      },
      newData: { snapshotId },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: args.auctionRoomId,
    });

    return { success: true, message: "Auction has been reset" };
  },
});
