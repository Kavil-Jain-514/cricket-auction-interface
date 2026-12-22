// convex/auctionLiveQueries.ts - The hot queries: re-run on every bid, so they stay small and never read the players or teams tables broadly.
// Handlers only: convex/auctions.ts registers each one, so every function
// keeps its auctions:* path (AUDIT 2026-12 F-14). Nothing here is registered.
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";
import { getCurrentUser, getTournamentRole, isHiddenFrom } from "./auth";
import { findOwnerMembership } from "./members";
import { runsAuction } from "./policy";
import {
  latestLiveBid,
  loadBidContext,
  minNextBidFor,
  pendingRequestsFor,
  playerBasePriceFor,
} from "./bidCore";
import { DEFAULT_BASE_PRICE } from "./bidRules";
import { queryDef } from "./functionDefs";

/**
 * HOT query — subscribed by every viewer and re-sent on every bid / timer reset.
 *
 * Kept deliberately small so that with 150+ concurrent viewers, a bid only
 * fans out a lightweight payload (room + live bids), NOT the full roster. It
 * reads the auctionRoom document (which changes each bid) and the current
 * player's live bids only — it does NOT scan the players or teams tables.
 *
 * The heavy roster data (teams, sold players, stats, current-player details)
 * lives in `getAuctionRoster`, which is keyed on tournamentId + currentPlayerId
 * so it is NOT invalidated by per-bid room patches.
 */
export const getLiveAuction = queryDef({
  args: { auctionRoomId: v.id("auctionRooms") },
  handler: async (ctx, args) => {
    const auctionRoom = await ctx.db.get(args.auctionRoomId);
    if (!auctionRoom) return null;
    // Identity is read only for a deactivated tournament, so the normal
    // result stays shared across every viewer (P1-12).
    if (
      auctionRoom.tournamentHidden &&
      !(await getTournamentRole(ctx, auctionRoom.tournamentId))
    ) {
      return null;
    }

    let currentBidTeam: {
      _id: Id<"teams">;
      name: string;
      logoUrl?: string;
      colorPrimary: string;
    } | null = null;
    let currentBidAmount: number | undefined = undefined;
    let currentBidTeamId: string | undefined = undefined;
    let recentBids: Array<{
      _id: string;
      teamId: string;
      amount: number;
      timestamp: number;
    }> = [];
    let totalBidsCount = 0;

    if (auctionRoom.currentPlayerId) {
      // Single collect() — used for both display (sliced to 10) and total count.
      // Bid counts per player stay small (typically < 100), so collect() is safe here.
      const allLiveBids = await ctx.db
        .query("liveBids")
        .withIndex("by_player", (q) =>
          q.eq("playerId", auctionRoom.currentPlayerId!),
        )
        .order("desc")
        .collect();

      totalBidsCount = allLiveBids.length;
      const bids = allLiveBids.slice(0, 10);

      if (bids.length > 0) {
        currentBidAmount = bids[0].amount;
        currentBidTeamId = bids[0].teamId;
        const team = await ctx.db.get(bids[0].teamId);
        currentBidTeam = team
          ? { _id: team._id, name: team.name, logoUrl: team.logoUrl, colorPrimary: team.colorPrimary }
          : null;
      }

      recentBids = bids.map((b) => ({
        _id: b._id,
        teamId: b.teamId,
        amount: b.amount,
        timestamp: b.timestamp,
      }));
    }

    // Only the fields clients read: never the unsold queue (~35 bytes per
    // queued player, on every bid, for every viewer) or who created the room.
    const room = {
      _id: auctionRoom._id,
      tournamentId: auctionRoom.tournamentId,
      status: auctionRoom.status,
      currentPlayerId: auctionRoom.currentPlayerId,
      bidTimerEndsAt: auctionRoom.bidTimerEndsAt,
      pausedTimeRemaining: auctionRoom.pausedTimeRemaining,
      auctionPhase: auctionRoom.auctionPhase,
      roundNumber: auctionRoom.roundNumber,
      unsoldRoundTotal: auctionRoom.unsoldRoundTotal,
      unsoldCursor: auctionRoom.unsoldCursor,
      roundStalled: auctionRoom.roundStalled,
      currentSetId: auctionRoom.currentSetId,
      rehearsal: auctionRoom.rehearsal,
    };

    return {
      auctionRoom: room,
      // Latest live-bid amount only (undefined when no bids yet). The client
      // falls back to the current player's base price from `getAuctionRoster`.
      currentBidAmount,
      currentBidTeamId,
      currentBidTeam,
      recentBids,
      totalBidsCount,
      // Server timestamp for client clock-skew correction
      serverTime: Date.now(),
    };
  },
});

/**
 * PER-OWNER paddle state. Reads identity, so each owner gets their own
 * subscription — fine, since there are only a handful of owners per room.
 * Viewers and admins get null and the page skips it for them entirely.
 * Kept separate so getLiveAuction / getAuctionRoster stay identity-free.
 */
export const getMyPaddle = queryDef({
  args: {
    auctionRoomId: v.id("auctionRooms"),
    // Lets a non-owner get null WITHOUT reading the room doc, which is patched
    // on every bid: otherwise every signed-in viewer's (uncached, per-user)
    // subscription re-ran per bid (AUDIT 2026-11 PERF-001). Optional only for
    // older bundles still in browsers.
    tournamentId: v.optional(v.id("tournaments")),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;

    if (args.tournamentId !== undefined) {
      if (!(await findOwnerMembership(ctx, user._id, args.tournamentId))) return null;
    }

    const auctionRoom = await ctx.db.get(args.auctionRoomId);
    if (!auctionRoom) return null;
    if (args.tournamentId !== undefined && auctionRoom.tournamentId !== args.tournamentId) return null;

    const membership = await findOwnerMembership(
      ctx,
      user._id,
      auctionRoom.tournamentId,
    );
    if (!membership) return null;

    const team = await ctx.db.get(membership.teamId);
    if (!team) return null;

    const bidCtx = await loadBidContext(ctx, auctionRoom, team);
    const { tournament } = bidCtx;
    const playerId = auctionRoom.currentPlayerId;

    // Newest request from my team decides both "pending" and the last outcome.
    const [myPending, newest] = await Promise.all([
      playerId
        ? pendingRequestsFor(ctx, auctionRoom._id, playerId).then(
            (rs) => rs.find((r) => r.teamId === team._id) ?? null,
          )
        : null,
      ctx.db
        .query("bidRequests")
        .withIndex("by_team", (q) => q.eq("teamId", team._id))
        .order("desc")
        .first(),
    ]);
    const lastResolved =
      newest && newest.status !== "pending" && newest.playerId === playerId
        ? newest
        : null;

    return {
      bidMode: tournament.settings.bidMode ?? "admin_only",
      team: {
        _id: team._id,
        name: team.name,
        logoUrl: team.logoUrl,
        colorPrimary: team.colorPrimary,
      },
      purseRemaining: team.purseRemaining,
      playersNeeded: Math.max(
        0,
        tournament.settings.maxPlayersPerTeam - bidCtx.teamPlayers.length,
      ),
      maxAllowedBid: bidCtx.allowedMax,
      // Squad rule stopping this team from taking the current player, if any.
      ruleBlock: bidCtx.squadRuleBlock,
      minNextBid: bidCtx.minNextBid,
      currentBid: bidCtx.latestBid?.amount ?? null,
      minBidIncrement: tournament.settings.minBidIncrement,
      incrementSlabs: tournament.settings.incrementSlabs ?? [],
      isLeading: bidCtx.latestBid?.teamId === team._id,
      currentPlayerId: playerId ?? null,
      myPending: myPending
        ? {
            _id: myPending._id,
            amount: myPending.amount,
            createdAt: myPending.createdAt,
          }
        : null,
      lastResolved: lastResolved
        ? {
            _id: lastResolved._id,
            status: lastResolved.status,
            reason: lastResolved.reason,
            amount: lastResolved.amount,
          }
        : null,
    };
  },
});

/**
 * ADMIN-ONLY incoming-raises tray: the current player's pending owner raises,
 * newest first, plus the minimum valid next bid so the console can highlight
 * the newest raise that would still be accepted.
 */
export const getPendingBidRequests = queryDef({
  args: { auctionRoomId: v.id("auctionRooms") },
  handler: async (ctx, args) => {
    const empty = { requests: [], minNextBid: null };
    const auctionRoom = await ctx.db.get(args.auctionRoomId);
    if (!auctionRoom) return empty;
    // The tournament's console staff only (any other caller sees an empty tray).
    if (!runsAuction(await getTournamentRole(ctx, auctionRoom.tournamentId))) return empty;
    const playerId = auctionRoom.currentPlayerId;
    if (!playerId) return empty;

    const [pending, player, tournament, latestBid] = await Promise.all([
      pendingRequestsFor(ctx, auctionRoom._id, playerId),
      ctx.db.get(playerId),
      ctx.db.get(auctionRoom.tournamentId),
      latestLiveBid(ctx, playerId),
    ]);
    if (!player || !tournament) return empty;

    const teams = new Map(
      (
        await Promise.all(
          [...new Set(pending.map((r) => r.teamId))].map((id) =>
            ctx.db.get(id),
          ),
        )
      ).flatMap((t) => (t ? [[t._id, t] as const] : [])),
    );

    return {
      requests: pending.map((r) => ({
        _id: r._id,
        teamId: r.teamId,
        teamName: teams.get(r.teamId)?.name ?? "Unknown team",
        logoUrl: teams.get(r.teamId)?.logoUrl,
        colorPrimary: teams.get(r.teamId)?.colorPrimary ?? "#64748b",
        amount: r.amount,
        createdAt: r.createdAt,
      })),
      minNextBid: minNextBidFor(
        latestBid,
        playerBasePriceFor(player, tournament),
        tournament,
      ),
    };
  },
});

/**
 * Latest SOLD / UNSOLD event for a room — the authoritative source for the
 * viewer result popup. Viewers show the popup when a new event id appears,
 * instead of reconstructing the result from client-side ref timing across the
 * separately-updating hot/cold queries (which was racy). Enriched with the
 * player photo and winning-team logo/color, which the raw event does not store.
 *
 * Only re-fans-out when a new sale event is written (or the tournament base
 * price / player photo changes), NOT on every bid — the finalization events are
 * infrequent, so the extra document reads here are cheap.
 */
export const getLatestSaleEvent = queryDef({
  args: { auctionRoomId: v.id("auctionRooms") },
  handler: async (ctx, args) => {
    // Scan a small recent window and pick the newest sold/unsold event. Between
    // two sales there are only a handful of intervening events (player_started,
    // pause/resume, restart), so a bounded window reliably contains the latest.
    const recentEvents = await ctx.db
      .query("auctionEvents")
      .withIndex("by_room_timestamp", (q) =>
        q.eq("auctionRoomId", args.auctionRoomId),
      )
      .order("desc")
      .take(25);

    const sale = recentEvents.find(
      (e) => e.type === "player_sold" || e.type === "player_unsold",
    );
    if (!sale) return null;

    const data = sale.data as {
      playerId?: string;
      teamId?: string;
      amount?: number;
      basePrice?: number;
      playerName?: string;
      teamName?: string;
    };
    const sold = sale.type === "player_sold";

    // Enrich with photo / team branding not stored on the event.
    const player = data.playerId
      ? await ctx.db.get(data.playerId as Id<"players">)
      : null;
    // Hidden check through the player's tournament, never the room doc
    // (which changes on every bid).
    const tournament = player ? await ctx.db.get(player.tournamentId) : null;
    if (
      (await isHiddenFrom(ctx, tournament))
    ) {
      return null;
    }
    const team =
      sold && data.teamId ? await ctx.db.get(data.teamId as Id<"teams">) : null;

    // Unsold events carry the resolved base price in `data.basePrice` (written by
    // finalizePlayerSale / markPlayerFinalUnsold). Reading it here — instead of
    // the auctionRoom doc — keeps this query OUT of the per-bid room-patch
    // invalidation set, so it no longer re-fans to every viewer on each bid
    // after an unsold result. (P1-2). Fallbacks cover legacy events.
    let amount = data.amount ?? 0;
    if (!sold) {
      amount = data.basePrice ?? player?.basePrice ?? DEFAULT_BASE_PRICE;
    }

    return {
      eventId: sale._id,
      timestamp: sale.timestamp,
      sold,
      playerName: data.playerName ?? player?.name ?? "Player",
      playerPhotoUrl: player?.photoUrl,
      // A merged couple (players:mergeCouple): the second player's photo too.
      partnerPhoto: player?.partner?.name
        ? { name: player.partner.name, photoUrl: player.partner.photoUrl }
        : undefined,
      teamName: sold ? (data.teamName ?? team?.name ?? null) : null,
      teamLogoUrl: team?.logoUrl,
      teamColor: team?.colorPrimary,
      amount,
    };
  },
});
