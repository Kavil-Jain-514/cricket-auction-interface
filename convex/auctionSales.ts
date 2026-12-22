// convex/auctionSales.ts - Selling a player, final unsold, and restarting the player in auction.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { ConvexError, v } from "convex/values";
import { MutationCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { logAdminAction, RUN_AUCTION } from "./auth";
import {
  deleteLiveBidsFor,
  expectedStateArgs,
  type ExpectedState,
  expirePendingRaises,
  playerBasePriceFor,
  staleStateReason,
} from "./bidCore";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { withIdempotency } from "./idempotency";
import { loadRoomForStaff } from "./auctionLifecycle";
import { enqueueSoldNotification } from "./notifications";
import { bidTimerEndsAt, effectiveBasePrice, formatPrice } from "./bidRules";
import { mutationDef } from "./functionDefs";

/**
 * Finalize the current player's auction — either SOLD or UNSOLD.
 * - SOLD: assigns player to team, deducts from purse, archives bid history.
 * - UNSOLD: marks player unsold and clears current player from room.
 * Live bids are deleted after finalization; the winning bid is archived to `bids`.
 */
export const finalizePlayerSale = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    // Client-generated; a retry with the same id is a no-op (idempotency.ts).
    requestId: v.optional(v.string()),
    // The player and price the Sell was based on (bidCore.ts staleStateReason).
    ...expectedStateArgs,
  },
  handler: (ctx, args) =>
    withIdempotency(ctx, "finalizePlayerSale", args.auctionRoomId, args.requestId, () =>
      finalizePlayerSaleImpl(ctx, args),
    ),
});

async function finalizePlayerSaleImpl(
  ctx: MutationCtx,
  args: { auctionRoomId: Id<"auctionRooms"> } & ExpectedState,
) {
  const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

  if (auctionRoom.status !== "live") {
    return { success: false, reason: "Auction is not live" };
  }

  const currentPlayerId = auctionRoom.currentPlayerId;
  if (!currentPlayerId) {
    return { success: false, reason: "No player in auction" };
  }

  const winningBid = await ctx.db
    .query("liveBids")
    .withIndex("by_player", (q) => q.eq("playerId", currentPlayerId))
    .order("desc")
    .first();

  const stale = staleStateReason(auctionRoom, winningBid, args);
  if (stale) return { success: false, reason: stale };
  await expirePendingRaises(ctx, auctionRoom._id, currentPlayerId, "Player left the block");

  const player = await ctx.db.get(currentPlayerId);
  if (!player) throw new ConvexError("Player not found");

  const tournament = await ctx.db.get(auctionRoom.tournamentId);
  if (!tournament) throw new ConvexError("Tournament not found");

  const playerBasePrice = playerBasePriceFor(player, tournament);

  const now = Date.now();
  const result = {
    playerName: player.name,
    teamName: null as string | null,
    amount: winningBid?.amount || playerBasePrice,
    sold: false,
  };

  if (winningBid) {
    // PLAYER SOLD
    const team = await ctx.db.get(winningBid.teamId);
    if (!team) throw new ConvexError("Winning team not found");

    // Defensive: placeBid already checked the purse, but a correction since
    // then could have lowered it. Never debit a team below zero.
    if (team.purseRemaining < winningBid.amount) {
      return {
        success: false,
        reason: `${team.name} can no longer afford this bid (${formatPrice(team.purseRemaining)} left, bid ${formatPrice(winningBid.amount)}). Revert the bid or restart the player.`,
      };
    }

    result.teamName = team.name;
    result.sold = true;

    // Only the winning bid is archived to `bids`; the rest go.
    const bidCount = await deleteLiveBidsFor(ctx, currentPlayerId);

    await Promise.all([
      ctx.db.patch(currentPlayerId, {
        teamId: winningBid.teamId,
        soldPrice: winningBid.amount,
        auctionStatus: "sold",
        updatedAt: now,
      }),
      ctx.db.patch(winningBid.teamId, {
        purseRemaining: team.purseRemaining - winningBid.amount,
        purseSpent: team.purseSpent + winningBid.amount,
        updatedAt: now,
      }),
      ctx.db.patch(args.auctionRoomId, {
        currentPlayerId: undefined,
        bidTimerEndsAt: undefined,
        updatedAt: now,
      }),
      ctx.db.insert("bids", {
        auctionRoomId: args.auctionRoomId,
        playerId: currentPlayerId,
        teamId: winningBid.teamId,
        amount: winningBid.amount,
        timestamp: winningBid.timestamp,
        isFinal: true,
        source: winningBid.source,
        userId: winningBid.userId,
      }),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "player_sold",
        data: {
          playerId: currentPlayerId,
          teamId: winningBid.teamId,
          amount: winningBid.amount,
          playerName: player.name,
          teamName: team.name,
          // Only the winning bid is archived to `bids`, so keep the count
          // here for the results export's sale log.
          bidCount,
        },
        timestamp: now,
      }),
    ]);

    // WhatsApp to the sold player: only a row in the outbox here, sent by a
    // separate worker, so messaging can never affect the sale (P1-14).
    // Never during a rehearsal: those sales are rewound.
    if (!auctionRoom.rehearsal) {
      await enqueueSoldNotification(ctx, {
        player,
        team,
        tournament,
        soldPrice: winningBid.amount,
      });
    }
  } else {
    // PLAYER UNSOLD
    await Promise.all([
      ctx.db.patch(currentPlayerId, {
        auctionStatus: "unsold",
        updatedAt: now,
      }),
      ctx.db.patch(args.auctionRoomId, {
        currentPlayerId: undefined,
        bidTimerEndsAt: undefined,
        updatedAt: now,
      }),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "player_unsold",
        // basePrice is stored on the event so getLatestSaleEvent can show the
        // unsold amount WITHOUT reading the (per-bid-mutated) room doc. (P1-2)
        data: {
          playerId: currentPlayerId,
          playerName: player.name,
          basePrice: playerBasePrice,
        },
        timestamp: now,
      }),
    ]);
  }

  // Refresh denormalized counts now that this player left "in_auction" for
  // "sold"/"unsold" (keeps getAuctionRoster's stats + bid limits correct).
  await syncTournamentAuctionCounts(ctx, auctionRoom.tournamentId);

  await logAdminAction(ctx, {
    userId: admin._id,
    userEmail: admin.email,
    action: result.sold ? "player_sold" : "player_unsold",
    targetType: "player",
    targetId: currentPlayerId,
    newData: {
      playerName: result.playerName,
      teamName: result.teamName,
      amount: result.amount,
      sold: result.sold,
    },
    tournamentId: auctionRoom.tournamentId,
    auctionRoomId: args.auctionRoomId,
  });

  return { ...result, success: true };
}

/**
 * Mark the player currently in auction as FINAL UNSOLD — a terminal state.
 *
 * Used during the unsold (second) round when an admin decides a player will not
 * play for any team. The player is removed from the auction pool entirely:
 * startNextPlayer only draws from "pending" / "unsold", so a "final_unsold"
 * player is never picked again, and the counts/history queries ignore it too.
 */
export const markPlayerFinalUnsold = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    expectedPlayerId: expectedStateArgs.expectedPlayerId,
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (auctionRoom.status !== "live") {
      return { success: false, reason: "Auction is not live" };
    }

    const currentPlayerId = auctionRoom.currentPlayerId;
    if (!currentPlayerId) {
      return { success: false, reason: "No player in auction" };
    }
    const stale = staleStateReason(auctionRoom, null, {
      expectedPlayerId: args.expectedPlayerId,
    });
    if (stale) return { success: false, reason: stale };
    await expirePendingRaises(ctx, auctionRoom._id, currentPlayerId, "Player left the block");

    const player = await ctx.db.get(currentPlayerId);
    if (!player) throw new ConvexError("Player not found");

    // Resolve the effective base price now so it can be stored on the event
    // (lets getLatestSaleEvent avoid a per-bid room read — P1-2).
    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    const playerBasePrice = effectiveBasePrice(
      player,
      tournament?.settings ?? {},
    );

    // Clear any live bids placed on this player before removing them.
    await deleteLiveBidsFor(ctx, currentPlayerId);

    const now = Date.now();
    await Promise.all([
      ctx.db.patch(currentPlayerId, {
        auctionStatus: "final_unsold",
        teamId: undefined,
        soldPrice: undefined,
        updatedAt: now,
      }),
      ctx.db.patch(args.auctionRoomId, {
        currentPlayerId: undefined,
        bidTimerEndsAt: undefined,
        updatedAt: now,
      }),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "player_unsold",
        data: {
          playerId: currentPlayerId,
          playerName: player.name,
          basePrice: playerBasePrice,
          final: true,
        },
        timestamp: now,
      }),
    ]);

    // Player left "in_auction" for the terminal "final_unsold" state — refresh
    // the denormalized counts so stats + bid limits stay correct.
    await syncTournamentAuctionCounts(ctx, auctionRoom.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "player_final_unsold",
      targetType: "player",
      targetId: currentPlayerId,
      newData: { playerName: player.name },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: args.auctionRoomId,
    });

    return { success: true, playerName: player.name };
  },
});

/**
 * Restart bidding for the current player — clears ALL live bids and resets the
 * timer to the tournament default. The player remains in_auction.
 */
export const restartCurrentPlayer = mutationDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    expectedPlayerId: expectedStateArgs.expectedPlayerId,
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);

    if (!auctionRoom.currentPlayerId) {
      return { success: false as const, reason: "No player currently in auction" };
    }
    const stale = staleStateReason(auctionRoom, null, {
      expectedPlayerId: args.expectedPlayerId,
    });
    if (stale) return { success: false as const, reason: stale };

    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const bidCount = await deleteLiveBidsFor(ctx, auctionRoom.currentPlayerId);
    const now = Date.now();

    await expirePendingRaises(ctx, auctionRoom._id, auctionRoom.currentPlayerId, "Price moved");

    // Reset the timer and record the event once all deletes are done.
    await Promise.all([
      ctx.db.patch(args.auctionRoomId, {
        bidTimerEndsAt: bidTimerEndsAt(tournament.settings, now),
        updatedAt: now,
      }),
      ctx.db.insert("auctionEvents", {
        auctionRoomId: args.auctionRoomId,
        type: "player_restarted",
        data: { playerId: auctionRoom.currentPlayerId },
        timestamp: now,
      }),
      logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "restart_current_player",
        targetType: "auction",
        targetId: args.auctionRoomId,
        previousData: {
          playerId: auctionRoom.currentPlayerId,
          bidCount,
        },
        tournamentId: auctionRoom.tournamentId,
        auctionRoomId: args.auctionRoomId,
      }),
    ]);

    return { success: true as const };
  },
});
