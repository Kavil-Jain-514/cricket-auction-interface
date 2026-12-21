// convex/admin.ts - Admin-only mutations for managing auction data
import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { logAdminAction, requireTournamentRole, RUN_AUCTION } from "./auth";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { loadRoomForStaff } from "./auctionLifecycle";
import { deleteLiveBidsFor, expectedStateArgs, expirePendingRaises, staleStateReason } from "./bidCore";
import {
  bidTimerEndsAt,
  DEFAULT_BASE_PRICE,
  DEFAULT_MAX_PLAYERS_PER_TEAM,
  isSquadFull,
  isWholeRupees,
  maxAllowedBid,
  reserveBasePrice,
  formatPrice,
} from "./bidRules";
import type { Doc, Id } from "./_generated/dataModel";
import { purseFromSales } from "./money";
import { maxRuleViolation, minRuleShortfall, minRuleSlots } from "./squadRules";
import { MAX_BASE_PURSE } from "./validation";

// Purse amounts in error messages, in the same unit as the screens.
const formatPurse = (amount: number) => formatPrice(amount);

/**
 * A sold price set by hand must be a positive whole number of rupees: a
 * negative price would credit the team and NaN would poison the purse
 * (AUDIT 2026-10 P1-2).
 */
function assertSoldPrice(price: number) {
  if (!isWholeRupees(price) || price <= 0) {
    throw new ConvexError("Sold price must be a whole number of rupees above zero");
  }
}

/**
 * The checks placeBid applies (bidCore.applyBid), for a player put on a team
 * by hand: squad size, the squad rules (max per category/role, and room left
 * for unmet minimums: AUDIT 2026-11 DATA-004), and the purse reserve.
 * `teamSquad` and `purseRemaining` are the team's state WITHOUT `player`.
 * Throws a readable error.
 */
function assertCanAffordPlayer(
  tournament: Doc<"tournaments"> | null,
  args: { purseRemaining: number; teamSquad: Doc<"players">[]; player: Doc<"players">; price: number },
) {
  const maxPlayersPerTeam = tournament?.settings?.maxPlayersPerTeam ?? DEFAULT_MAX_PLAYERS_PER_TEAM;
  const playersOnTeam = args.teamSquad.length;
  if (isSquadFull(playersOnTeam, maxPlayersPerTeam)) {
    throw new ConvexError(
      `This team's squad is full (${maxPlayersPerTeam} players).`,
    );
  }
  const squadRules = tournament?.settings.squadRules;
  const categories = tournament?.settings.categories;
  const ruleSlots = minRuleSlots(
    squadRules,
    args.teamSquad,
    args.player,
    tournament?.auctionCounts?.minPendingBasePriceByRule,
  );
  const ruleBlock =
    maxRuleViolation(squadRules, categories, args.teamSquad, args.player) ??
    minRuleShortfall(ruleSlots, squadRules, categories, Math.max(0, maxPlayersPerTeam - playersOnTeam - 1));
  if (ruleBlock) throw new ConvexError(ruleBlock);
  const reservePrice = reserveBasePrice({
    minPendingBasePrice: tournament?.auctionCounts?.minPendingBasePrice,
    currentPlayerBasePrice: undefined,
    tournamentBasePrice: tournament?.settings?.basePrice ?? DEFAULT_BASE_PRICE,
  });
  const allowedMax = maxAllowedBid({
    purseRemaining: args.purseRemaining,
    playersOnTeam,
    maxPlayersPerTeam,
    reservePrice,
    minRuleSlots: ruleSlots,
  });
  if (args.price > allowedMax) {
    const slotsAfter = maxPlayersPerTeam - playersOnTeam - 1;
    throw new ConvexError(
      `This would leave the team unable to fill their squad. They'd have ${formatPurse(args.purseRemaining - args.price)} remaining but need ${formatPurse(slotsAfter * reservePrice)} to fill ${slotsAfter} more slot(s) at base price. Max allowed: ${formatPurse(allowedMax)}.`,
    );
  }
}

/**
 * Corrections are only allowed on players outside the live block and outside
 * the captain slots. A player on the block would be double-settled by
 * finalizePlayerSale; captains are pre-assigned and never auctioned.
 */
async function assertCorrectable(ctx: MutationCtx, player: Doc<"players">) {
  if (player.auctionStatus === "in_auction") {
    throw new ConvexError("Player is on the block; finalise first");
  }
  const teams = await ctx.db
    .query("teams")
    .withIndex("by_tournament", (q) =>
      q.eq("tournamentId", player.tournamentId),
    )
    .collect();
  const captainOf = teams.find((t) => t.captainPlayerId === player._id);
  if (captainOf) {
    throw new ConvexError(
      `${player.name} is the captain of ${captainOf.name} and is not part of the auction`,
    );
  }
}

/**
 * Couple tournaments: a correction can't sell a solo nobody merged either.
 * One already sold (an auction from before this rule) can still be corrected.
 */
function assertSellableEntry(tournament: Doc<"tournaments"> | null, player: Doc<"players">) {
  if (tournament?.settings.format === "couple" && !player.partner && player.auctionStatus !== "sold") {
    throw new ConvexError(`${player.name} isn't in a couple yet, so they can't be sold. Merge them first.`);
  }
}

/**
 * Re-price a player already sold to `team`: checks the price difference fits
 * the purse and the squad reserve, then moves only the difference.
 */
async function applySoldPriceChange(
  ctx: MutationCtx,
  args: {
    player: Doc<"players">;
    team: Doc<"teams">;
    newPrice: number;
    tournament: Doc<"tournaments"> | null;
  },
) {
  const { player, team, newPrice, tournament } = args;
  const oldSoldPrice = player.soldPrice || 0;
  const priceDifference = newPrice - oldSoldPrice;

  // Check if team has enough purse for price increase
  if (priceDifference > 0 && priceDifference > team.purseRemaining) {
    throw new ConvexError(
      `Team has insufficient purse for price increase. Available: ${formatPrice(team.purseRemaining)}`,
    );
  }

  // Squad completion check: after price change, can team still fill remaining slots?
  const teamCurrentPlayers = await ctx.db
    .query("players")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  // Price the player as if re-bought: refund their old price, exclude them from the count.
  assertCanAffordPlayer(tournament, {
    purseRemaining: team.purseRemaining + oldSoldPrice,
    teamSquad: teamCurrentPlayers.filter((p) => p._id !== player._id),
    player,
    price: newPrice,
  });

  await ctx.db.patch(team._id, {
    purseRemaining: team.purseRemaining - priceDifference,
    purseSpent: team.purseSpent + priceDifference,
    updatedAt: Date.now(),
  });
}

/** Return a sold player's price to their team (no-op if not sold). */
async function refundSoldPlayer(ctx: MutationCtx, player: Doc<"players">) {
  const soldPrice = player.soldPrice || 0;
  if (player.auctionStatus !== "sold" || !player.teamId || soldPrice <= 0) {
    return null;
  }
  const team = await ctx.db.get(player.teamId);
  if (!team) return null;
  await ctx.db.patch(team._id, {
    purseRemaining: team.purseRemaining + soldPrice,
    purseSpent: team.purseSpent - soldPrice,
    updatedAt: Date.now(),
  });
  return team;
}

/**
 * Debit `price` from a team for a player who is not (or no longer) counted
 * against it. Reads the team fresh so a refund earlier in the same mutation is
 * seen.
 */
async function debitTeamForPlayer(
  ctx: MutationCtx,
  args: {
    teamId: Id<"teams">;
    player: Doc<"players">;
    price: number;
    tournament: Doc<"tournaments"> | null;
  },
) {
  const team = await ctx.db.get(args.teamId);
  if (!team) throw new ConvexError("Team not found");

  if (args.price > team.purseRemaining) {
    throw new ConvexError(
      `Team has insufficient purse. Available: ${formatPrice(team.purseRemaining)}, Required: ${formatPrice(args.price)}`,
    );
  }

  // Squad completion check: after this sale, can the team still fill remaining slots?
  const teamCurrentPlayers = await ctx.db
    .query("players")
    .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
    .collect();
  assertCanAffordPlayer(args.tournament, {
    purseRemaining: team.purseRemaining,
    teamSquad: teamCurrentPlayers.filter((p) => p._id !== args.player._id),
    player: args.player,
    price: args.price,
  });

  await ctx.db.patch(args.teamId, {
    purseRemaining: team.purseRemaining - args.price,
    purseSpent: team.purseSpent + args.price,
    updatedAt: Date.now(),
  });
  return team;
}

// ═══════════════════════════════════════════════════════════════════════════
// PLAYER MANAGEMENT - Admin can modify ANY player data during live auction
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Reassign a sold player to a different team
 * - Updates player's teamId
 * - Adjusts purse balances for both teams
 * - Optionally adjust sold price
 * - Reassigning to the player's current team only re-prices them
 */
export const reassignPlayer = mutation({
  args: {
    playerId: v.id("players"),
    newTeamId: v.id("teams"),
    newSoldPrice: v.optional(v.number()),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, player.tournamentId, RUN_AUCTION);

    const newTeam = await ctx.db.get(args.newTeamId);
    if (!newTeam) throw new ConvexError("New team not found");

    if (newTeam.tournamentId !== player.tournamentId) {
      throw new ConvexError("New team is not part of this player's tournament");
    }

    await assertCorrectable(ctx, player);

    const oldTeamId = player.teamId;
    const oldSoldPrice = player.soldPrice || 0;
    const newSoldPrice = args.newSoldPrice ?? oldSoldPrice;
    assertSoldPrice(newSoldPrice);
    const tournament = await ctx.db.get(player.tournamentId);
    assertSellableEntry(tournament, player);

    // Get old team if exists
    const oldTeam = oldTeamId ? await ctx.db.get(oldTeamId) : null;

    if (player.auctionStatus === "sold" && oldTeamId === args.newTeamId) {
      // Same team: refunding then debiting would read a stale purse, so move
      // only the price difference.
      if (newSoldPrice !== oldSoldPrice) {
        await applySoldPriceChange(ctx, {
          player,
          team: newTeam,
          newPrice: newSoldPrice,
          tournament,
        });
      }
    } else {
      // Refund old team's purse if player was previously sold, then debit the
      // new team (read fresh inside debitTeamForPlayer).
      await refundSoldPlayer(ctx, player);
      await debitTeamForPlayer(ctx, {
        teamId: args.newTeamId,
        player,
        price: newSoldPrice,
        tournament,
      });
    }

    // Update player
    await ctx.db.patch(args.playerId, {
      teamId: args.newTeamId,
      soldPrice: newSoldPrice,
      auctionStatus: "sold",
      updatedAt: Date.now(),
    });

    // Log the action
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "reassign_player",
      targetType: "player",
      targetId: args.playerId,
      previousData: {
        teamId: oldTeamId,
        soldPrice: oldSoldPrice,
        teamName: oldTeam?.name,
      },
      newData: {
        teamId: args.newTeamId,
        soldPrice: newSoldPrice,
        teamName: newTeam.name,
        reason: args.reason,
      },
      tournamentId: player.tournamentId,
    });

    // Status may have changed (pending/unsold -> sold) — refresh denormalized counts.
    await syncTournamentAuctionCounts(ctx, player.tournamentId);

    return { success: true, message: "Player reassigned successfully" };
  },
});

/**
 * Update sold price for a player
 * - Adjusts team's purse balance accordingly
 */
export const updateSoldPrice = mutation({
  args: {
    playerId: v.id("players"),
    newSoldPrice: v.number(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, player.tournamentId, RUN_AUCTION);

    await assertCorrectable(ctx, player);
    assertSoldPrice(args.newSoldPrice);

    if (player.auctionStatus !== "sold" || !player.teamId) {
      throw new ConvexError("Player is not sold to any team");
    }

    const team = await ctx.db.get(player.teamId);
    if (!team) throw new ConvexError("Team not found");

    const oldSoldPrice = player.soldPrice || 0;
    const tournament = await ctx.db.get(player.tournamentId);

    await applySoldPriceChange(ctx, {
      player,
      team,
      newPrice: args.newSoldPrice,
      tournament,
    });

    // Update player
    await ctx.db.patch(args.playerId, {
      soldPrice: args.newSoldPrice,
      updatedAt: Date.now(),
    });

    // Log the action
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "update_sold_price",
      targetType: "player",
      targetId: args.playerId,
      previousData: { soldPrice: oldSoldPrice },
      newData: { soldPrice: args.newSoldPrice, reason: args.reason },
      tournamentId: player.tournamentId,
    });

    return { success: true, message: "Sold price updated successfully" };
  },
});

/**
 * Change player auction status
 * - Can mark sold player as unsold (returns to pool)
 * - Can mark unsold player as sold (assigns to team)
 * - sold -> sold refunds the old team before debiting the new one
 */
export const updatePlayerStatus = mutation({
  args: {
    playerId: v.id("players"),
    newStatus: v.union(
      v.literal("pending"),
      v.literal("sold"),
      v.literal("unsold"),
    ),
    teamId: v.optional(v.id("teams")),
    soldPrice: v.optional(v.number()),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.playerId);
    if (!player) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, player.tournamentId, RUN_AUCTION);

    await assertCorrectable(ctx, player);

    const oldStatus = player.auctionStatus;
    const oldTeamId = player.teamId;
    const oldSoldPrice = player.soldPrice || 0;

    // If changing TO sold, require team and price
    if (args.newStatus === "sold") {
      if (!args.teamId)
        throw new ConvexError("Team ID required when marking as sold");
      if (args.soldPrice === undefined)
        throw new ConvexError("Sold price required when marking as sold");
      assertSoldPrice(args.soldPrice);

      const newTeam = await ctx.db.get(args.teamId);
      if (!newTeam) throw new ConvexError("Team not found");
      if (newTeam.tournamentId !== player.tournamentId) {
        throw new ConvexError("Team is not part of this player's tournament");
      }
      assertSellableEntry(await ctx.db.get(player.tournamentId), player);
    }

    // If the player was sold, refund the old team FIRST — whatever the new
    // status — so a sold -> sold change never double-counts.
    await refundSoldPlayer(ctx, player);

    if (args.newStatus === "sold") {
      const tournament = await ctx.db.get(player.tournamentId);
      await debitTeamForPlayer(ctx, {
        teamId: args.teamId!,
        player,
        price: args.soldPrice!,
        tournament,
      });
    }

    // Update player
    await ctx.db.patch(args.playerId, {
      auctionStatus: args.newStatus,
      teamId: args.newStatus === "sold" ? args.teamId : undefined,
      soldPrice: args.newStatus === "sold" ? args.soldPrice : undefined,
      updatedAt: Date.now(),
    });

    // Log the action
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "update_player_status",
      targetType: "player",
      targetId: args.playerId,
      previousData: {
        status: oldStatus,
        teamId: oldTeamId,
        soldPrice: oldSoldPrice,
      },
      newData: {
        status: args.newStatus,
        teamId: args.teamId,
        soldPrice: args.soldPrice,
        reason: args.reason,
      },
      tournamentId: player.tournamentId,
    });

    // Status changed (pending/sold/unsold) — refresh denormalized counts.
    await syncTournamentAuctionCounts(ctx, player.tournamentId);

    return {
      success: true,
      message: `Player status updated to ${args.newStatus}`,
    };
  },
});

// ═══════════════════════════════════════════════════════════════════════════
// LIVE BID MANAGEMENT - Admin can modify current auction state
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Clear all bids for current player and restart bidding
 */
export const clearCurrentPlayerBids = mutation({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    reason: v.string(),
    expectedPlayerId: expectedStateArgs.expectedPlayerId,
  },
  handler: async (ctx, args) => {
    const { room: auctionRoom, user: admin } = await loadRoomForStaff(ctx, args.auctionRoomId, RUN_AUCTION);
    const reason = requireReason(args.reason);

    if (!auctionRoom.currentPlayerId) {
      return { success: false as const, reason: "No player currently in auction" };
    }
    const stale = staleStateReason(auctionRoom, null, {
      expectedPlayerId: args.expectedPlayerId,
    });
    if (stale) return { success: false as const, reason: stale };

    const bidCount = await deleteLiveBidsFor(ctx, auctionRoom.currentPlayerId);

    await expirePendingRaises(ctx, auctionRoom._id, auctionRoom.currentPlayerId, "Price moved");

    // Reset timer — liveBids table is now the source of truth; do not write legacy fields
    const tournament = await ctx.db.get(auctionRoom.tournamentId);
    const now = Date.now();

    await ctx.db.patch(args.auctionRoomId, {
      bidTimerEndsAt: bidTimerEndsAt(tournament?.settings ?? {}, now),
      updatedAt: now,
    });

    // Log the action
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "clear_player_bids",
      targetType: "auction",
      targetId: args.auctionRoomId,
      previousData: { bidCount },
      newData: { reason },
      tournamentId: auctionRoom.tournamentId,
      auctionRoomId: args.auctionRoomId,
    });

    return { success: true as const, message: `Cleared ${bidCount} bids` };
  },
});

// ═══════════════════════════════════════════════════════════════════════════
// PURSE TOOLS — keep remaining + spent == basePurse + purseAdjustment
// ═══════════════════════════════════════════════════════════════════════════

const MAX_REASON_LENGTH = 200;

/** Trimmed reason; throws when blank (every money change must say why). */
function requireReason(raw: string): string {
  const reason = raw.trim();
  if (reason === "") throw new ConvexError("A reason is required");
  if (reason.length > MAX_REASON_LENGTH) {
    throw new ConvexError(`Keep the reason to ${MAX_REASON_LENGTH} characters or fewer`);
  }
  return reason;
}

/**
 * Give a team money or take it away outside a sale (a penalty, a sponsor
 * top-up). Recorded in team.purseAdjustment so the reconciliation stays ok:
 * remaining moves by `amount`, spent is untouched.
 */
export const adjustTeamPurse = mutation({
  args: {
    teamId: v.id("teams"),
    amount: v.number(), // positive adds, negative deducts
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.teamId);
    if (!team) throw new ConvexError("Team not found");
    const admin = await requireTournamentRole(ctx, team.tournamentId, RUN_AUCTION);
    const reason = requireReason(args.reason);
    if (!Number.isInteger(args.amount) || args.amount === 0) {
      throw new ConvexError("Adjustment must be a non-zero whole number of rupees");
    }
    // A slipped zero (₹10,00,00,00,000) must not reach the purse (DATA-005).
    if (Math.abs(args.amount) > MAX_BASE_PURSE) {
      throw new ConvexError(`An adjustment can be at most ${formatPurse(MAX_BASE_PURSE)} either way`);
    }

    const purseRemaining = team.purseRemaining + args.amount;
    if (purseRemaining < 0) {
      throw new ConvexError(
        `That would take ${team.name}'s purse below zero (${formatPurse(team.purseRemaining)} left)`,
      );
    }
    const purseAdjustment = (team.purseAdjustment ?? 0) + args.amount;

    await ctx.db.patch(args.teamId, {
      purseRemaining,
      purseAdjustment,
      updatedAt: Date.now(),
    });

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "adjust_team_purse",
      targetType: "team",
      targetId: args.teamId,
      previousData: {
        purseRemaining: team.purseRemaining,
        purseAdjustment: team.purseAdjustment ?? 0,
      },
      newData: { purseRemaining, purseAdjustment, amount: args.amount, reason },
      tournamentId: team.tournamentId,
    });

    return { success: true, purseRemaining, purseAdjustment };
  },
});

/**
 * Repair a team's purse from the source of truth: spent = sum of its sold
 * players' prices, remaining = basePurse + purseAdjustment - spent. Replaces
 * the old resetTeamPurse, which zeroed the purse even with players sold.
 */
export const recalculateTeamPurse = mutation({
  args: {
    teamId: v.id("teams"),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.teamId);
    if (!team) throw new ConvexError("Team not found");
    const admin = await requireTournamentRole(ctx, team.tournamentId, RUN_AUCTION);
    const reason = requireReason(args.reason);
    const tournament = await ctx.db.get(team.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const players = await ctx.db
      .query("players")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    const { purseSpent, purseRemaining } = purseFromSales(
      tournament.settings.basePurse,
      team,
      players.filter((p) => p.auctionStatus === "sold").map((p) => p.soldPrice ?? 0),
    );
    if (purseRemaining < 0) {
      throw new ConvexError(
        `${team.name}'s sold players cost ${formatPurse(purseSpent)}, more than its purse. Correct the sold prices first.`,
      );
    }

    await ctx.db.patch(args.teamId, {
      purseRemaining,
      purseSpent,
      updatedAt: Date.now(),
    });

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "recalculate_team_purse",
      targetType: "team",
      targetId: args.teamId,
      previousData: {
        purseRemaining: team.purseRemaining,
        purseSpent: team.purseSpent,
      },
      newData: { purseRemaining, purseSpent, reason },
      tournamentId: team.tournamentId,
    });

    return { success: true, purseRemaining, purseSpent };
  },
});
