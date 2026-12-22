// convex/auctionRosterQueries.ts - The cold queries: re-run once per player, and never read the auctionRooms document.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { ConvexError, v } from "convex/values";
import { Id, Doc } from "./_generated/dataModel";
import { isHiddenFrom, requireTournamentRole, RUN_AUCTION } from "./auth";
import { auctionCountsEqual, computeAuctionCounts } from "./auctionCounts";
import { toPublicPlayer } from "./projections";
import { loadUnmergedSolos } from "./auctionLifecycle";
import { unmergedSolosMessage } from "./coupleEntries";
import { maxRuleViolation, minRuleShortfall, minRuleSlots, ruleStatus } from "./squadRules";
import {
  captainIdsOf,
  DEFAULT_BASE_PRICE,
  DEFAULT_MAX_PLAYERS_PER_TEAM,
  effectiveBasePrice,
  teamPurseTotal,
  isSquadFull,
  maxAllowedBid,
  reserveBasePrice,
  formatRupees,
} from "./bidRules";
import { queryDef } from "./functionDefs";

/**
 * COLD query — the full roster (teams, sold players, stats, current-player
 * details, squad-completion maxAllowedBid).
 *
 * Intentionally keyed on `tournamentId` + `currentPlayerId` (passed by the
 * client from the hot query) instead of reading the auctionRoom document, so
 * that per-bid / per-timer patches to the room do NOT invalidate this query.
 * It therefore only re-runs — and only re-fans-out to viewers — when a player
 * is actually sold/unsold, a new player starts, or a team purse changes.
 */
export const getAuctionRoster = queryDef({
  args: {
    tournamentId: v.id("tournaments"),
    currentPlayerId: v.optional(v.id("players")),
    // Viewers pass false: the sold list grows with every sale and was most of
    // this payload, re-sent to every viewer twice per player (P1-11). They
    // read it from getSoldPlayers only while a sheet needs it. Counts and
    // per-team numbers are unaffected. Absent = true (console, overlay).
    includeSoldPlayers: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    // Read only what the fan-out truly needs: teams, the current player, the
    // tournament (which carries denormalized counts), and the SOLD players
    // (needed for the complete screen, squad sheets, and per-team counts).
    // Pending/unsold players are NOT scanned here — their counts and the
    // minimum pending base price come from tournament.auctionCounts, maintained
    // write-side by syncTournamentAuctionCounts. This keeps the query O(sold)
    // instead of O(all players) on every sale fan-out.
    const [currentPlayer, teams, tournament, soldPlayersRaw] =
      await Promise.all([
        args.currentPlayerId ? ctx.db.get(args.currentPlayerId) : null,
        ctx.db
          .query("teams")
          .withIndex("by_tournament", (q) =>
            q.eq("tournamentId", args.tournamentId),
          )
          .collect(),
        ctx.db.get(args.tournamentId),
        ctx.db
          .query("players")
          .withIndex("by_tournament_status", (q) =>
            q
              .eq("tournamentId", args.tournamentId)
              .eq("auctionStatus", "sold"),
          )
          .collect(),
      ]);
    // Deactivated: staff only (identity is read only in this case).
    if (
      (await isHiddenFrom(ctx, tournament))
    ) {
      return null;
    }

    // Captains are pre-assigned and never auctioned — exclude them from every
    // count/list here (mirrors syncTournamentAuctionCounts on the write side).
    const captainPlayerIds = captainIdsOf(teams);

    // Trim sold players to only the fields needed by the client (complete screen + purse map).
    const soldPlayers = soldPlayersRaw
      .filter((p) => !captainPlayerIds.has(p._id))
      .map(toSoldPlayerSummary);

    const maxPlayersPerTeam = tournament?.settings.maxPlayersPerTeam ?? DEFAULT_MAX_PLAYERS_PER_TEAM;
    const tournamentSettings = tournament?.settings ?? {};
    const tournamentBasePrice = tournament?.settings.basePrice ?? DEFAULT_BASE_PRICE;
    // Player's own price, else its category's, else the tournament's.
    const currentPlayerBasePrice = currentPlayer
      ? effectiveBasePrice(currentPlayer, tournamentSettings)
      : undefined;

    // Pending/unsold counts + min pending base price from the denormalized
    // counts. Fall back to a live scan for tournaments created before the
    // backfill ran (auctionCounts still undefined).
    let pendingCount: number;
    let unsoldCount: number;
    let minPendingBasePrice: number | undefined;
    const counts = tournament?.auctionCounts;
    if (counts) {
      pendingCount = counts.pending;
      unsoldCount = counts.unsold;
      minPendingBasePrice = counts.minPendingBasePrice;
    } else {
      const [pendingPlayers, unsoldPlayers] = await Promise.all([
        ctx.db
          .query("players")
          .withIndex("by_tournament_status", (q) =>
            q
              .eq("tournamentId", args.tournamentId)
              .eq("auctionStatus", "pending"),
          )
          .collect(),
        ctx.db
          .query("players")
          .withIndex("by_tournament_status", (q) =>
            q
              .eq("tournamentId", args.tournamentId)
              .eq("auctionStatus", "unsold"),
          )
          .collect(),
      ]);
      const pendingNonCaptains = pendingPlayers.filter(
        (p) => !captainPlayerIds.has(p._id),
      );
      pendingCount = pendingNonCaptains.length;
      unsoldCount = unsoldPlayers.filter(
        (p) => !captainPlayerIds.has(p._id),
      ).length;
      minPendingBasePrice =
        pendingNonCaptains.length > 0
          ? Math.min(
              ...pendingNonCaptains.map((p) =>
                effectiveBasePrice(p, tournamentSettings),
              ),
            )
          : undefined;
    }

    // Same reserve price placeBid enforces (bidRules.ts): min pending base
    // price, else the current player's base price, else the tournament default.
    const minBasePrice = reserveBasePrice({
      minPendingBasePrice,
      currentPlayerBasePrice,
      tournamentBasePrice,
    });

    // Build team player counts from soldPlayers already fetched above — avoids N+1 per-team queries
    const teamPlayerCounts = new Map<string, number>();
    for (const p of soldPlayers) {
      if (p.teamId) {
        teamPlayerCounts.set(
          p.teamId,
          (teamPlayerCounts.get(p.teamId) || 0) + 1,
        );
      }
    }

    // Squad rules need each team's players (role + category); group the sold
    // players already loaded above — no extra reads.
    const squadRules = tournament?.settings.squadRules;
    const categories = tournament?.settings.categories;
    const soldByTeam = new Map<string, Doc<"players">[]>();
    if (squadRules?.length) {
      for (const p of soldPlayersRaw) {
        if (!p.teamId || captainPlayerIds.has(p._id)) continue;
        soldByTeam.set(p.teamId, [...(soldByTeam.get(p.teamId) ?? []), p]);
      }
    }

    // Calculate max allowed bids without extra DB queries — same helpers as placeBid
    const teamsWithMaxBid = teams.map((team) => {
      const currentTeamPlayerCount = teamPlayerCounts.get(team._id) || 0;
      const teamSquad = soldByTeam.get(team._id) ?? [];
      const ruleSlots = currentPlayer
        ? minRuleSlots(
            squadRules,
            teamSquad,
            currentPlayer,
            tournament?.auctionCounts?.minPendingBasePriceByRule,
          )
        : [];
      // Same block placeBid returns as its reason (bidCore.loadBidContext).
      const ruleBlock = currentPlayer
        ? (maxRuleViolation(squadRules, categories, teamSquad, currentPlayer) ??
          minRuleShortfall(
            ruleSlots,
            squadRules,
            categories,
            Math.max(0, maxPlayersPerTeam - currentTeamPlayerCount - 1),
          ))
        : null;

      // Only what auction screens show: this payload goes to every viewer on
      // every player change, and whole team docs were ~90% of it
      // (AUDIT 2026-11 PERF-006). Owner, sponsor and captain details live on
      // the tournament's team pages (teams:listByTournament).
      return {
        _id: team._id,
        name: team.name,
        logoUrl: team.logoUrl,
        colorPrimary: team.colorPrimary,
        purseRemaining: team.purseRemaining,
        purseSpent: team.purseSpent,
        playerCount: currentTeamPlayerCount,
        playersNeeded: maxPlayersPerTeam - currentTeamPlayerCount,
        isSquadFull: isSquadFull(currentTeamPlayerCount, maxPlayersPerTeam),
        maxAllowedBid: maxAllowedBid({
          purseRemaining: team.purseRemaining,
          playersOnTeam: currentTeamPlayerCount,
          maxPlayersPerTeam,
          reservePrice: minBasePrice,
          minRuleSlots: ruleSlots,
        }),
        ruleBlock,
        // "WK 0/1"-style status for the team card; [] without squad rules.
        ruleStatus: ruleStatus(squadRules, categories, teamSquad),
      };
    });

    return {
      // Always the public projection: this query is shared by every viewer and
      // must stay identity-free, so never branch on the caller's role here.
      // basePrice is resolved (player → category → tournament) so every
      // client shows the price placeBid enforces.
      currentPlayer: currentPlayer
        ? { ...toPublicPlayer(currentPlayer), basePrice: currentPlayerBasePrice }
        : null,
      teams: teamsWithMaxBid,
      // Trimmed projection, not the raw doc — keeps this fan-out payload
      // bounded regardless of what other fields end up on the tournament
      // (e.g. a logo stored inline instead of as a hosted URL).
      tournament: tournament
        ? {
            _id: tournament._id,
            name: tournament.name,
            logoUrl: tournament.logoUrl,
            settings: tournament.settings,
          }
        : null,
      soldPlayers: args.includeSoldPlayers === false ? [] : soldPlayers,
      minBasePrice,
      stats: {
        total:
          pendingCount +
          soldPlayers.length +
          unsoldCount +
          (currentPlayer ? 1 : 0),
        pending: pendingCount,
        sold: soldPlayers.length,
        unsold: unsoldCount,
        inAuction: currentPlayer ? 1 : 0,
      },
    };
  },
});

/** The sold-player fields clients use (squad sheets, complete screen, insights). */
function toSoldPlayerSummary(p: Doc<"players">) {
  return {
    _id: p._id,
    name: p.name,
    role: p.role,
    categoryId: p.categoryId, // owner insights: fair-value bands by category
    soldPrice: p.soldPrice,
    teamId: p.teamId,
  };
}

/**
 * Sold players for the viewer's teams sheet, complete screen and owner
 * insights. Subscribed only while one of those is showing, so it stays out of
 * the always-on viewer payload (P1-11). Identity-free unless the tournament
 * is deactivated.
 */
export const getSoldPlayers = queryDef({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) return [];
    if (
      (await isHiddenFrom(ctx, tournament))
    ) {
      return [];
    }
    const [sold, teams] = await Promise.all([
      ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q.eq("tournamentId", args.tournamentId).eq("auctionStatus", "sold"),
        )
        .collect(),
      ctx.db
        .query("teams")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
        .collect(),
    ]);
    const captainIds = captainIdsOf(teams);
    return sold.filter((p) => !captainIds.has(p._id)).map(toSoldPlayerSummary);
  },
});

/**
 * SOLD + UNSOLD history for the viewer history sheets. Intended to be
 * subscribed lazily (only while a history sheet is open) so it stays out of the
 * always-on hot/cold payload. Sold entries are enriched with the winning team's
 * name/color/logo and sorted by price (highest first).
 */
export const getAuctionHistory = queryDef({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    // Query sold/unsold directly via the by_tournament_status compound index so
    // we never read pending / in-auction players (cheaper for large rosters).
    const [soldPlayers, unsoldPlayers, teams, tournament] = await Promise.all([
      ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q.eq("tournamentId", args.tournamentId).eq("auctionStatus", "sold"),
        )
        .collect(),
      ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q.eq("tournamentId", args.tournamentId).eq("auctionStatus", "unsold"),
        )
        .collect(),
      ctx.db
        .query("teams")
        .withIndex("by_tournament", (q) =>
          q.eq("tournamentId", args.tournamentId),
        )
        .collect(),
      ctx.db.get(args.tournamentId),
    ]);

    if (
      (await isHiddenFrom(ctx, tournament))
    ) {
      return { sold: [], unsold: [] };
    }

    const teamMap = new Map(teams.map((t) => [t._id, t]));
    const tournamentSettings = tournament?.settings ?? {};

    // Captains are never auctioned — keep them out of sold/unsold history.
    const captainPlayerIds = captainIdsOf(teams);

    const sold = soldPlayers
      .filter((p) => !captainPlayerIds.has(p._id))
      .map((p) => {
        const team = p.teamId ? teamMap.get(p.teamId) : undefined;
        return {
          _id: p._id,
          name: p.name,
          role: p.role,
          photoUrl: p.photoUrl,
          soldPrice: p.soldPrice ?? 0,
          teamId: p.teamId,
          teamName: team?.name ?? null,
          teamColor: team?.colorPrimary,
          teamLogoUrl: team?.logoUrl,
        };
      })
      .sort((a, b) => b.soldPrice - a.soldPrice);

    // basePrice can be undefined on the player (inherited from its category or
    // the tournament), so resolve it the same way placeBid does.
    const unsold = unsoldPlayers
      .filter((p) => !captainPlayerIds.has(p._id))
      .map((p) => ({
        _id: p._id,
        name: p.name,
        role: p.role,
        photoUrl: p.photoUrl,
        basePrice: effectiveBasePrice(p, tournamentSettings),
      }));

    return { sold, unsold };
  },
});

// Get auction rooms for a tournament
/**
 * ADMIN-ONLY reconciliation — proves every purse and status count is correct.
 *
 * For each team: purseSpent must equal the sum of its sold players' soldPrice,
 * and purseRemaining + purseSpent must equal the team's purse (its own, else
 * settings.basePurse) plus its purseAdjustment. Player counts
 * per status must match the denormalized tournament.auctionCounts.
 *
 * Reads only the tournament, its teams and its players — never the auction
 * room or liveBids — so it does not re-run on bids. Subscribed only by the
 * admin console; NOT part of the viewer hot path, so reading identity is fine.
 */
export const getReconciliation = queryDef({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    await requireTournamentRole(ctx, args.tournamentId, RUN_AUCTION);

    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const [teams, players] = await Promise.all([
      ctx.db
        .query("teams")
        .withIndex("by_tournament", (q) =>
          q.eq("tournamentId", args.tournamentId),
        )
        .collect(),
      ctx.db
        .query("players")
        .withIndex("by_tournament", (q) =>
          q.eq("tournamentId", args.tournamentId),
        )
        .collect(),
    ]);

    const issues: Array<{
      kind: "purse_spent" | "purse_total" | "orphan_sale" | "status_counts";
      teamId?: Id<"teams">;
      playerId?: Id<"players">;
      message: string;
    }> = [];

    const basePurse = tournament.settings.basePurse;
    const soldTotals = new Map<Id<"teams">, number>();
    const teamIds = new Set(teams.map((t) => t._id));

    for (const p of players) {
      if (p.auctionStatus !== "sold") continue;
      if (!p.teamId || !teamIds.has(p.teamId)) {
        issues.push({
          kind: "orphan_sale",
          playerId: p._id,
          message: `${p.name} is marked sold but has no team in this tournament`,
        });
        continue;
      }
      soldTotals.set(p.teamId, (soldTotals.get(p.teamId) ?? 0) + (p.soldPrice ?? 0));
    }

    for (const team of teams) {
      const sold = soldTotals.get(team._id) ?? 0;
      if (team.purseSpent !== sold) {
        issues.push({
          kind: "purse_spent",
          teamId: team._id,
          message: `${team.name}: spent ${formatRupees(team.purseSpent)} but sold players total ${formatRupees(sold)}`,
        });
      }
      const purseTotal = teamPurseTotal(basePurse, team);
      if (team.purseRemaining + team.purseSpent !== purseTotal) {
        issues.push({
          kind: "purse_total",
          teamId: team._id,
          message: `${team.name}: remaining ${formatRupees(team.purseRemaining)} + spent ${formatRupees(team.purseSpent)} ≠ ${team.purse !== undefined ? "team purse" : "base purse"} ${formatRupees(team.purse ?? basePurse)}${team.purseAdjustment ? ` + adjustments ${formatRupees(team.purseAdjustment)}` : ""}`,
        });
      }
    }

    const expected = computeAuctionCounts(players, teams, tournament.settings);
    if (!auctionCountsEqual(tournament.auctionCounts, expected)) {
      const stored = tournament.auctionCounts;
      issues.push({
        kind: "status_counts",
        message: stored
          ? `Stored counts (pending ${stored.pending}, sold ${stored.sold}, unsold ${stored.unsold}, on block ${stored.inAuction}) differ from players (pending ${expected.pending}, sold ${expected.sold}, unsold ${expected.unsold}, on block ${expected.inAuction})`
          : "Status counts have not been computed for this tournament",
      });
    }

    return { ok: issues.length === 0, issues };
  },
});

/**
 * CONSOLE-ONLY: the solos a couple auction is waiting for (loadUnmergedSolos)
 * and what to do about them. Like getReconciliation, it never reads the room
 * or bids, so it doesn't re-run on bids and isn't on the viewer hot path.
 */
export const getUnmergedSolos = queryDef({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    await requireTournamentRole(ctx, args.tournamentId, RUN_AUCTION);
    const solos = await loadUnmergedSolos(ctx, args.tournamentId);
    return { playerIds: solos.map((p) => p._id), message: unmergedSolosMessage(solos) };
  },
});

export const getAuctionRooms = queryDef({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (
      (await isHiddenFrom(ctx, tournament))
    ) {
      return [];
    }
    return await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .collect();
  },
});
