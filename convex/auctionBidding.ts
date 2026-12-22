// convex/auctionBidding.ts - Bids: console bids, owner raises and the requests they queue, and reverting the last bid.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { ConvexError, v } from "convex/values";
import { MutationCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { getCurrentUser, logAdminAction, requireTournamentRole, RUN_AUCTION } from "./auth";
import { findOwnerMembership } from "./members";
import {
  applyBid,
  BID_SPACING_MS,
  expectedStateArgs,
  type ExpectedState,
  expirePendingRaises,
  latestLiveBid,
  pendingRequestsFor,
  staleStateReason,
} from "./bidCore";
import { withIdempotency } from "./idempotency";
import { loadRoomForStaff } from "./auctionLifecycle";
import { mutationDef } from "./functionDefs";

// FAST BID - Only writes to liveBids table, NO auctionRoom update (Admin only)
export const placeBid = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    teamId: v.id("teams"),
    amount: v.number(),
    // Client-generated; a retry with the same id is a no-op (idempotency.ts).
    requestId: v.optional(v.string()),
    // What the console saw when it bid (bidCore.ts staleStateReason).
    ...expectedStateArgs,
  },
  handler: (ctx, args) =>
    withIdempotency(ctx, "placeBid", args.auctionRoomId, args.requestId, () => placeBidImpl(ctx, args)),
});

async function placeBidImpl(
  ctx: MutationCtx,
  args: { auctionRoomId: Id<"auctionRooms">; teamId: Id<"teams">; amount: number } & ExpectedState,
) {
  // Only the tournament's staff can call bids from the console
  const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

  const team = await ctx.db.get(args.teamId);
  if (!team) throw new ConvexError("Team not found");

  // Validation + write live in bidCore.ts, shared with owner raises.
  return await applyBid(ctx, {
    room: auctionRoom,
    team,
    amount: args.amount,
    source: "admin",
    userId: admin._id,
    expectedPlayerId: args.expectedPlayerId,
    expectedCurrentBid: args.expectedCurrentBid,
  });
}

/**
 * Owner raise from the bidding paddle. The caller's team is resolved from
 * their membership — there is no teamId argument, so an owner can only ever
 * bid for their own team. `amount` defaults to the minimum valid next bid.
 *
 * - bidMode "open": the raise is applied immediately via applyBid.
 * - bidMode "confirm": applyBid runs as a dry run, then a pending bidRequest
 *   is queued for the auctioneer (superseding this team's previous one). The
 *   room is not patched, so getLiveAuction does not re-run for it.
 */
export const raiseBid = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    amount: v.optional(v.number()),
    // What the paddle showed when the owner tapped (bidCore.ts staleStateReason).
    ...expectedStateArgs,
  },
  handler: async (ctx, args) => {
    const auctionRoom = await ctx.db.get(args.auctionRoomId);
    if (!auctionRoom) throw new ConvexError("Auction room not found");

    const user = await getCurrentUser(ctx);
    if (!user) return { success: false as const, reason: "Sign in to bid" };

    const membership = await findOwnerMembership(
      ctx,
      user._id,
      auctionRoom.tournamentId,
    );
    if (!membership) {
      return {
        success: false as const,
        reason: "You are not an owner in this auction",
      };
    }

    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const bidMode = tournament.settings.bidMode ?? "admin_only";
    if (bidMode === "admin_only") {
      return { success: false as const, reason: "Owner bidding is off" };
    }

    const team = await ctx.db.get(membership.teamId);
    if (!team) throw new ConvexError("Team not found");

    const bid = {
      room: auctionRoom,
      team,
      amount: args.amount,
      source: "owner" as const,
      userId: user._id,
      expectedPlayerId: args.expectedPlayerId,
      expectedCurrentBid: args.expectedCurrentBid,
    };
    if (bidMode === "open") return await applyBid(ctx, bid);

    const check = await applyBid(ctx, { ...bid, dryRun: true });
    if (!check.success) return check;
    const playerId = auctionRoom.currentPlayerId!;

    const lastRequest = await ctx.db
      .query("bidRequests")
      .withIndex("by_team", (q) => q.eq("teamId", team._id))
      .order("desc")
      .first();
    if (lastRequest && Date.now() - lastRequest.createdAt < BID_SPACING_MS) {
      return {
        success: false as const,
        reason: "Please wait before bidding again",
      };
    }

    // One pending raise per team: the newest replaces the older one.
    const pending = await pendingRequestsFor(ctx, auctionRoom._id, playerId);
    await Promise.all(
      pending
        .filter((r) => r.teamId === team._id)
        .map((r) => ctx.db.patch(r._id, { status: "superseded" })),
    );

    const latest = await latestLiveBid(ctx, playerId);
    const requestId = await ctx.db.insert("bidRequests", {
      auctionRoomId: auctionRoom._id,
      playerId,
      teamId: team._id,
      userId: user._id,
      amount: check.amount,
      status: "pending",
      basedOnBid: latest?.amount ?? null,
      createdAt: Date.now(),
    });

    return {
      success: true as const,
      pending: true,
      requestId,
      amount: check.amount,
      teamId: team._id,
    };
  },
});

/**
 * Auctioneer accepts an owner's raise. Re-validated through applyBid because
 * the price may have moved since the owner raised; a stale request is marked
 * rejected with the reason. On success, other pending raises at or below the
 * new price are superseded.
 */
export const acceptBidRequest = mutationDef({
  args: {
    requestId: v.id("bidRequests"),
    // Client-generated retry key (named so it doesn't clash with requestId,
    // the raise being accepted); a repeat is a no-op (idempotency.ts).
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new ConvexError("Bid request not found");
    return await withIdempotency(ctx, "acceptBidRequest", request.auctionRoomId, args.idempotencyKey, () =>
      acceptBidRequestImpl(ctx, { requestId: args.requestId }),
    );
  },
});

async function acceptBidRequestImpl(ctx: MutationCtx, args: { requestId: Id<"bidRequests"> }) {
  const request = await ctx.db.get(args.requestId);
  if (!request) throw new ConvexError("Bid request not found");
  const auctionRoom = await ctx.db.get(request.auctionRoomId);
  if (!auctionRoom) throw new ConvexError("Auction room not found");
  const admin = await requireTournamentRole(ctx, auctionRoom.tournamentId, RUN_AUCTION);
  if (request.status !== "pending") {
    return { success: false as const, reason: "Request is no longer pending" };
  }

  if (auctionRoom.currentPlayerId !== request.playerId) {
    await ctx.db.patch(request._id, {
      status: "superseded",
      reason: "Player is no longer up",
    });
    return { success: false as const, reason: "Player is no longer up" };
  }

  const membership = await findOwnerMembership(
    ctx,
    request.userId,
    auctionRoom.tournamentId,
  );
  if (membership?.teamId !== request.teamId) {
    await ctx.db.patch(request._id, {
      status: "rejected",
      reason: "Owner removed",
    });
    return { success: false as const, reason: "Owner removed" };
  }

  const team = await ctx.db.get(request.teamId);
  if (!team) throw new ConvexError("Team not found");

  // Only at the price the owner raised from (absent on legacy requests).
  const result = await applyBid(ctx, {
    room: auctionRoom,
    team,
    amount: request.amount,
    source: "owner",
    userId: request.userId,
    expectedPlayerId: request.playerId,
    expectedCurrentBid: request.basedOnBid,
  });
  if (!result.success) {
    await ctx.db.patch(request._id, {
      status: "rejected",
      reason: result.reason,
    });
    return result;
  }

  // applyBid expired every pending raise on this player, this one included.
  await Promise.all([
    ctx.db.patch(request._id, { status: "accepted", reason: undefined }),
    logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "accept_bid_request",
      targetType: "auction",
      targetId: auctionRoom._id,
      newData: {
        requestId: request._id,
        playerId: request.playerId,
        teamId: request.teamId,
        ownerUserId: request.userId,
        amount: request.amount,
      },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: auctionRoom._id,
    }),
  ]);

  return result;
}

/** Auctioneer declines an owner's raise. */
export const rejectBidRequest = mutationDef({
  args: {
    requestId: v.id("bidRequests"),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new ConvexError("Bid request not found");
    const auctionRoom = await ctx.db.get(request.auctionRoomId);
    if (!auctionRoom) throw new ConvexError("Auction room not found");
    const admin = await requireTournamentRole(ctx, auctionRoom.tournamentId, RUN_AUCTION);
    if (request.status !== "pending") {
      return { success: false as const, reason: "Request is no longer pending" };
    }

    const reason = args.reason?.trim().slice(0, 200) || "Declined by the auctioneer";

    await Promise.all([
      ctx.db.patch(request._id, { status: "rejected", reason }),
      logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "reject_bid_request",
        targetType: "auction",
        targetId: request.auctionRoomId,
        newData: {
          requestId: request._id,
          playerId: request.playerId,
          teamId: request.teamId,
          ownerUserId: request.userId,
          amount: request.amount,
          reason,
        },
        tournamentId: auctionRoom?.tournamentId,
        auctionRoomId: request.auctionRoomId,
      }),
    ]);

    return { success: true as const };
  },
});

/** Remove the most recent bid for the current player (undo last bid). */
export const revertLastBid = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    // The bid being reverted is the one the console saw on top, so a double
    // confirm or a second console can't remove a second bid (P1-1).
    ...expectedStateArgs,
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (!auctionRoom.currentPlayerId) {
      return { success: false as const, reason: "No player currently in auction" };
    }

    const latestBid = await ctx.db
      .query("liveBids")
      .withIndex("by_player", (q) =>
        q.eq("playerId", auctionRoom.currentPlayerId!),
      )
      .order("desc")
      .first();

    const stale = staleStateReason(auctionRoom, latestBid, args);
    if (stale) return { success: false as const, reason: stale };

    if (!latestBid) {
      return { success: false as const, reason: "No bids to revert" };
    }

    await ctx.db.delete(latestBid._id);
    await expirePendingRaises(ctx, auctionRoom._id, latestBid.playerId, "Price moved");

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "revert_last_bid",
      targetType: "auction",
      targetId: args.auctionRoomId,
      previousData: {
        playerId: latestBid.playerId,
        teamId: latestBid.teamId,
        amount: latestBid.amount,
      },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: args.auctionRoomId,
    });

    return { success: true as const };
  },
});
