// convex/auctionRounds.ts - Choosing the next player and resolving a stalled round.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { ConvexError, v } from "convex/values";
import { Doc } from "./_generated/dataModel";
import { logAdminAction, RUN_AUCTION } from "./auth";
import { playerBasePriceFor } from "./bidCore";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { allSquadsFull, chooseNext, shuffleInPlace } from "./rounds";
import { completeAuction, loadRoomForStaff, loadUnmergedSolos } from "./auctionLifecycle";
import { unmergedSolosMessage } from "./coupleEntries";
import { bidTimerEndsAt, captainIdsOf } from "./bidRules";
import { mutationDef } from "./functionDefs";

/**
 * Pick and start the next player from the pending pool (random selection).
 * Falls back to unsold players if no pending players remain.
 * Marks the auction/tournament as completed when all squads are full or no players are left.
 * Couple tournaments: solos nobody merged are never drawn, and the auction
 * doesn't complete while any are left, so nobody is dropped silently.
 */
export const startNextPlayer = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (auctionRoom.status !== "live") {
      return { success: false, completed: false, reason: "Auction is not live" };
    }

    // Guard: refuse to load a new player while one is still in auction.
    // The UI disables the "Next" button, but that is client-only — two admin
    // tabs (or a click that races the subscription update) could otherwise
    // overwrite currentPlayerId and orphan the in-auction player. Finalize the
    // current player first.
    if (auctionRoom.currentPlayerId) {
      return {
        success: false,
        completed: false,
        reason: "A player is already in auction. Finalize the current player first.",
      };
    }

    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const teams = await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", auctionRoom.tournamentId))
      .collect();
    const byStatus = (status: "sold" | "pending" | "unsold") =>
      ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q.eq("tournamentId", auctionRoom.tournamentId).eq("auctionStatus", status),
        )
        .collect();

    // Unmerged solos keep the auction open while a team could still buy them
    // once merged. With every squad full nobody can, so they no longer block
    // the end: the completion names them (result and audit log) instead.
    const finish = async (reason: string, { squadsFull = false } = {}) => {
      const solos = await loadUnmergedSolos(ctx, auctionRoom.tournamentId);
      if (squadsFull && solos.length > 0) {
        return await completeAuction(ctx, auctionRoom, { user: admin, reason, leftOverSolos: solos.map((p) => p.name) });
      }
      const solosLeft = unmergedSolosMessage(solos);
      if (solosLeft) return { success: false, completed: false, reason: solosLeft };
      return await completeAuction(ctx, auctionRoom, { user: admin, reason });
    };

    if (allSquadsFull(teams.map((t) => t._id), (await byStatus("sold")).map((p) => p.teamId), tournament.settings.maxPlayersPerTeam)) {
      return await finish("all squads full", { squadsFull: true });
    }

    // Team captains are pre-assigned and must never be put up for auction.
    const captainPlayerIds = captainIdsOf(teams);
    const couplesOnly = tournament.settings.format === "couple";
    const canBeDrawn = (p: Doc<"players">) => !captainPlayerIds.has(p._id) && (!couplesOnly || !!p.partner);
    const pending = (await byStatus("pending")).filter(canBeDrawn);
    // The unsold pool is only needed once the main round is over.
    const unsold = pending.length > 0 ? [] : (await byStatus("unsold")).filter(canBeDrawn);

    const decision = chooseNext({
      room: auctionRoom,
      presentationOrder: tournament.settings.presentationOrder,
      categories: tournament.settings.categories,
      pending,
      unsold,
    });
    const now = Date.now();

    switch (decision.kind) {
      case "complete":
        return await finish("no players left");

      // Announcements load nobody: every client shows the banner, then the
      // auto-loader calls back in for the first player.
      case "enterSet":
        await ctx.db.patch(args.auctionRoomId, {
          auctionPhase: "main",
          roundNumber: 1,
          currentSetId: decision.setId,
          currentPlayerId: undefined,
          bidTimerEndsAt: undefined,
          updatedAt: now,
        });
        return { success: true, completed: false, enteredSet: decision.setId };

      case "enterUnsoldRound":
        await ctx.db.patch(args.auctionRoomId, {
          auctionPhase: "unsold",
          roundNumber: 2,
          unsoldQueue: decision.queue,
          unsoldCursor: 0,
          unsoldRoundTotal: decision.queue.length,
          roundStalled: undefined,
          currentPlayerId: undefined,
          bidTimerEndsAt: undefined,
          updatedAt: now,
        });
        return { success: true, completed: false, enteredUnsoldRound: true };

      case "stall":
        await ctx.db.patch(args.auctionRoomId, {
          roundStalled: true,
          currentPlayerId: undefined,
          bidTimerEndsAt: undefined,
          updatedAt: now,
        });
        return { success: true, completed: false, stalled: true };

      case "present": {
        // Put the player in the ring and broadcast it.
        const { player, roomPatch } = decision;
        const basePrice = playerBasePriceFor(player, tournament);
        await Promise.all([
          ctx.db.patch(player._id, { auctionStatus: "in_auction", updatedAt: now }),
          ctx.db.patch(args.auctionRoomId, {
            currentPlayerId: player._id,
            bidTimerEndsAt: bidTimerEndsAt(tournament.settings, now),
            roundStalled: undefined,
            updatedAt: now,
            ...roomPatch,
          }),
          ctx.db.insert("auctionEvents", {
            auctionRoomId: args.auctionRoomId,
            type: "player_started",
            data: { playerId: player._id, playerName: player.name, basePrice },
            timestamp: now,
          }),
          logAdminAction(ctx, {
            userId: admin._id,
            userEmail: admin.email,
            action: "start_next_player",
            targetType: "player",
            targetId: player._id,
            newData: { playerName: player.name, basePrice },
            tournamentId: auctionRoom.tournamentId,
            auctionRoomId: args.auctionRoomId,
          }),
        ]);
        // The picked player just moved pending/unsold -> in_auction.
        await syncTournamentAuctionCounts(ctx, auctionRoom.tournamentId);
        return { success: true, player };
      }
    }
  },
});

/**
 * Resolve a stalled unsold round (see the infinite-loop guard in
 * startNextPlayer). The admin chooses one of three actions:
 *   - "continue": run another unsold round with the same players (reshuffled).
 *   - "finalizeUnsold": mark every remaining unsold player final_unsold and end.
 *   - "end": end the auction, leaving the remaining players as unsold.
 * In a couple tournament none of them ends it while unmerged solos are left.
 */
export const resolveStalledRound = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    action: v.union(
      v.literal("continue"),
      v.literal("finalizeUnsold"),
      v.literal("end"),
    ),
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);
    if (!auctionRoom.roundStalled) {
      // Idempotent: nothing to resolve (another tab already handled it).
      return { success: true, alreadyResolved: true };
    }

    const teams = await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", auctionRoom.tournamentId),
      )
      .collect();
    const captainPlayerIds = captainIdsOf(teams);

    const unsoldPlayers = (
      await ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q
            .eq("tournamentId", auctionRoom.tournamentId)
            .eq("auctionStatus", "unsold"),
        )
        .collect()
    ).filter((p) => !captainPlayerIds.has(p._id));

    // Unmerged solos (couple tournaments) sit out the next round and block the end.
    const solos = await loadUnmergedSolos(ctx, auctionRoom.tournamentId);
    const soloIds = new Set(solos.map((p) => p._id));
    const nextRoundPlayers = unsoldPlayers.filter((p) => !soloIds.has(p._id));
    const solosLeft = unmergedSolosMessage(solos);
    if (solosLeft && (args.action !== "continue" || nextRoundPlayers.length === 0)) {
      return { success: false, reason: solosLeft };
    }

    const now = Date.now();

    // Logged by the caller below with the stalled-round action taken.
    const endAuction = () => completeAuction(ctx, auctionRoom);

    const audit = (action: string, newData: unknown) =>
      logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action,
        targetType: "auction",
        targetId: args.auctionRoomId,
        newData,
        tournamentId: auctionRoom.tournamentId,
        auctionRoomId: args.auctionRoomId,
      });

    if (args.action === "end") {
      await audit("end_auction_stalled_round", {
        unsoldLeft: unsoldPlayers.map((p) => p._id),
      });
      return await endAuction();
    }

    if (args.action === "finalizeUnsold") {
      // Remove everyone still unsold from the auction, then end. The patches are
      // independent per player, so run them concurrently.
      await Promise.all(
        unsoldPlayers.map((p) =>
          ctx.db.patch(p._id, {
            auctionStatus: "final_unsold",
            teamId: undefined,
            soldPrice: undefined,
            updatedAt: now,
          }),
        ),
      );
      await audit("final_unsold_stalled_round", {
        players: unsoldPlayers.map((p) => ({ playerId: p._id, name: p.name })),
      });
      return await endAuction();
    }

    // action === "continue": start another unsold round anyway (reshuffled).
    if (nextRoundPlayers.length === 0) {
      return await endAuction();
    }
    const nextQueue = shuffleInPlace(nextRoundPlayers.map((p) => p._id));
    const nextRound = (auctionRoom.roundNumber ?? 2) + 1;
    await ctx.db.patch(args.auctionRoomId, {
      auctionPhase: "unsold",
      roundNumber: nextRound,
      unsoldQueue: nextQueue,
      unsoldCursor: 0,
      unsoldRoundTotal: nextQueue.length,
      roundStalled: undefined,
      currentPlayerId: undefined,
      bidTimerEndsAt: undefined,
      updatedAt: now,
    });

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "continue_stalled_unsold_round",
      targetType: "auction",
      targetId: args.auctionRoomId,
      newData: { roundNumber: nextRound, players: nextQueue.length },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: args.auctionRoomId,
    });

    // currentPlayerId is cleared and roundStalled false → the client auto-loader
    // presents the first player of the new round.
    return { success: true, roundNumber: nextRound };
  },
});
