// convex/snapshots.ts - Automatic tournament snapshots (AUDIT 2026-10 P0-3).
// takeSnapshot copies every auction-state table for a tournament before a
// destructive action (restart, delete) and before the auction starts, so a
// mis-tap is recoverable. Rows are stored in chunks (snapshotChunks) to stay
// well under Convex's 1 MiB document limit for large rosters.
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { logAdminAction, OWNER_ONLY, RUN_AUCTION, requireTournamentRole } from "./auth";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { recomputeTeamPurses } from "./money";
import { assertFitsOneTransaction } from "./batch";
import { goLive, loadUnmergedSolos } from "./auctionLifecycle";
import { unmergedSolosMessage } from "./coupleEntries";
import { playerKey, restoreCouples } from "./coupleRows";
import { planLimits } from "./planTiers";
import { confirmsTournamentName } from "./validation";
import { isPlainObject, narrowSnapshotRows } from "./snapshotRows";

/** Rows per chunk: ~200 player docs is far below 1 MiB. */
const CHUNK_ROWS = 200;
/** Snapshots kept per tournament, besides the protected ones (pruneSnapshots). */
export const KEEP_SNAPSHOTS = 10;
/** Chunks deleted per pruning step: each can be close to 1 MiB. */
const PRUNE_CHUNKS_PER_STEP = 4;

/** The tables a snapshot holds, in restore order. */
export const SNAPSHOT_TABLES = [
  "tournament",
  "teams",
  "players",
  "auctionRooms",
  "liveBids",
  "bids",
  "auctionEvents",
  "groupDraws",
] as const;
export type SnapshotTable = (typeof SNAPSHOT_TABLES)[number];

/**
 * Copy the tournament's auction state. Callers check access first and pass
 * the acting user; returns the snapshot id for the audit row.
 */
export async function takeSnapshot(
  ctx: MutationCtx,
  tournamentId: Id<"tournaments">,
  reason: string,
  userId: Id<"users"> | undefined,
): Promise<Id<"tournamentSnapshots">> {
  const tournament = await ctx.db.get(tournamentId);
  if (!tournament) throw new ConvexError("Tournament not found");

  const [teams, players, rooms, groupDraws] = await Promise.all([
    ctx.db.query("teams").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).collect(),
    ctx.db.query("players").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).collect(),
    ctx.db.query("auctionRooms").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).collect(),
    ctx.db.query("groupDraws").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).collect(),
  ]);
  const perRoom = await Promise.all(
    rooms.map((room) =>
      Promise.all([
        ctx.db.query("liveBids").withIndex("by_room", (q) => q.eq("auctionRoomId", room._id)).collect(),
        ctx.db.query("bids").withIndex("by_auction_room", (q) => q.eq("auctionRoomId", room._id)).collect(),
        ctx.db.query("auctionEvents").withIndex("by_room_timestamp", (q) => q.eq("auctionRoomId", room._id)).collect(),
      ]),
    ),
  );
  const tables: Record<SnapshotTable, unknown[]> = {
    tournament: [tournament],
    teams,
    players,
    auctionRooms: rooms,
    liveBids: perRoom.flatMap(([live]) => live),
    bids: perRoom.flatMap(([, bids]) => bids),
    auctionEvents: perRoom.flatMap(([, , events]) => events),
    groupDraws,
  };

  const snapshotId = await ctx.db.insert("tournamentSnapshots", {
    tournamentId,
    tournamentName: tournament.name,
    reason,
    createdBy: userId,
    counts: {
      players: players.length,
      teams: teams.length,
      bids: tables.bids.length,
      events: tables.auctionEvents.length,
    },
    createdAt: Date.now(),
  });
  for (const table of SNAPSHOT_TABLES) {
    const rows = tables[table];
    for (let i = 0; i * CHUNK_ROWS < rows.length; i++) {
      await ctx.db.insert("snapshotChunks", {
        snapshotId,
        table,
        index: i,
        rows: rows.slice(i * CHUNK_ROWS, (i + 1) * CHUNK_ROWS),
      });
    }
  }
  // Keep the table bounded (AUDIT 2026-11 PERF-009); runs after this commits.
  await ctx.scheduler.runAfter(0, internal.snapshots.pruneSnapshots, { tournamentId });
  return snapshotId;
}

/**
 * Delete a tournament's surplus snapshots: all but the KEEP_SNAPSHOTS newest,
 * the newest "before start_auction" (the day's starting point) and any
 * rehearsal's rewind point (endRehearsal needs it). A few chunks per step,
 * then it schedules itself again, so no step reads more than a few MiB.
 */
export const pruneSnapshots = internalMutation({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args): Promise<{ done: boolean }> => {
    const snapshots = await ctx.db
      .query("tournamentSnapshots")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
      .order("desc")
      .collect();
    const rooms = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
      .collect();
    const protectedIds = new Set<Id<"tournamentSnapshots">>([
      ...snapshots.slice(0, KEEP_SNAPSHOTS).map((s) => s._id),
      ...rooms.flatMap((r) => (r.rehearsalSnapshotId ? [r.rehearsalSnapshotId] : [])),
    ]);
    const newestStart = snapshots.find((s) => s.reason === "before start_auction");
    if (newestStart) protectedIds.add(newestStart._id);

    const victim = snapshots.find((s) => !protectedIds.has(s._id));
    if (!victim) return { done: true };
    const chunks = await ctx.db
      .query("snapshotChunks")
      .withIndex("by_snapshot", (q) => q.eq("snapshotId", victim._id))
      .take(PRUNE_CHUNKS_PER_STEP);
    await Promise.all(chunks.map((c) => ctx.db.delete(c._id)));
    if (chunks.length < PRUNE_CHUNKS_PER_STEP) await ctx.db.delete(victim._id);
    await ctx.scheduler.runAfter(0, internal.snapshots.pruneSnapshots, args);
    return { done: false };
  },
});

/** A tournament's snapshots, newest first (no row data). Staff only. */
export const listForTournament = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    await requireTournamentRole(ctx, args.tournamentId, RUN_AUCTION);
    return await ctx.db
      .query("tournamentSnapshots")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
      .order("desc")
      .take(50);
  },
});

/** Every row of one snapshot, by table. Staff of that tournament only. */
export const getSnapshotData = query({
  args: { snapshotId: v.id("tournamentSnapshots") },
  handler: async (ctx, args) => {
    const snapshot = await ctx.db.get(args.snapshotId);
    if (!snapshot) throw new ConvexError("Snapshot not found");
    await requireTournamentRole(ctx, snapshot.tournamentId, RUN_AUCTION);
    return await readSnapshotRows(ctx, args.snapshotId);
  },
});

/** A stored row: the original document. */
export type SnapshotRow = { _id: string } & Record<string, unknown>;

/** All chunks of a snapshot reassembled per table. */
export async function readSnapshotRows(
  ctx: QueryCtx,
  snapshotId: Id<"tournamentSnapshots">,
): Promise<Record<SnapshotTable, SnapshotRow[]>> {
  const chunks = await ctx.db
    .query("snapshotChunks")
    .withIndex("by_snapshot", (q) => q.eq("snapshotId", snapshotId))
    .collect();
  const out = Object.fromEntries(
    SNAPSHOT_TABLES.map((t) => [t, [] as SnapshotRow[]]),
  ) as Record<SnapshotTable, SnapshotRow[]>;
  for (const chunk of chunks.sort((a, b) => a.index - b.index)) {
    out[chunk.table as SnapshotTable]?.push(...(chunk.rows as SnapshotRow[]));
  }
  return out;
}

// ── Restore ──────────────────────────────────────────────────────────────────

/**
 * Rows a restore touches, from the snapshot's stored counts: it deletes the
 * current bids and events and re-inserts the snapshot's, and patches every
 * player and team, so twice the snapshot's size is the budget (PERF-004).
 * A couple tournament also puts its couples back first (restoreCouples): one
 * more pass over the players, plus a registration and a row write per couple,
 * budgeted as twice the players (AUDIT 2026-12 F-03).
 */
function restoreSize(snapshot: Doc<"tournamentSnapshots">, tournament: Doc<"tournaments"> | null): number {
  const { players, teams, bids, events } = snapshot.counts;
  const couplePass = tournament?.settings.format === "couple" ? 2 * players : 0;
  return 2 * (players + teams + bids + events) + couplePass;
}

/** A stored row without its system fields, ready to insert again. */
function withoutSystemFields<T extends { _id: unknown; _creationTime: unknown }>(row: T): Omit<T, "_id" | "_creationTime"> {
  const { _id: _ignoredId, _creationTime: _ignoredTime, ...rest } = row;
  return rest;
}

/**
 * A snapshot's rows as today's documents (narrowSnapshotRows): every table is
 * checked before a restore writes anything, so a snapshot that no longer fits
 * the schema is refused whole instead of failing halfway. Tournament, team,
 * player and room rows are only patched (a few fields), so they may lack a
 * field made required since; bids, live bids and events are inserted whole.
 */
async function readCheckedSnapshot(ctx: QueryCtx, snapshotId: Id<"tournamentSnapshots">) {
  const raw = await readSnapshotRows(ctx, snapshotId);
  const patched = { allowMissing: true };
  return {
    tournament: narrowSnapshotRows("tournament", raw.tournament, patched),
    teams: narrowSnapshotRows("teams", raw.teams, patched),
    players: narrowSnapshotRows("players", raw.players, patched),
    auctionRooms: narrowSnapshotRows("auctionRooms", raw.auctionRooms, patched),
    liveBids: narrowSnapshotRows("liveBids", raw.liveBids),
    bids: narrowSnapshotRows("bids", raw.bids),
    auctionEvents: narrowSnapshotRows("auctionEvents", raw.auctionEvents),
  };
}

/**
 * Put a tournament's auction state back to a snapshot. Teams and players are
 * patched in place; bids, events and live bids are replaced by the snapshot's.
 * Couples merged or split since are first put back as they were
 * (restoreCouples), and players are matched by playerKey: a split gives a
 * player a new row id, so the snapshot's ids are translated to today's.
 * `missing.sales` names the players sold in the snapshot but deleted since. A player sold after the snapshot goes back to
 * pending. Rooms come back in `roomStatus(snapshotStatus)`. Callers check
 * access and audit.
 *
 * Purses are then rebuilt from the restored players (money.ts), not trusted
 * from the snapshot copy: a team created after the snapshot, or a sold player
 * deleted since, would otherwise keep money its players no longer account for
 * (AUDIT 2026-11 DATA-001). `repricedTeams` lists the teams whose purse
 * differed from the snapshot's copy, for the audit row.
 */
async function applySnapshot(
  ctx: MutationCtx,
  snapshot: Doc<"tournamentSnapshots">,
  roomStatus: (status: Doc<"auctionRooms">["status"]) => Doc<"auctionRooms">["status"],
) {
  const rows = await readCheckedSnapshot(ctx, snapshot._id);
  const tournamentId = snapshot.tournamentId;
  const now = Date.now();
  const missing = { teams: 0, rooms: 0, sales: [] as string[] };

  const snapTournament = rows.tournament[0];
  if (snapTournament) {
    await ctx.db.patch(tournamentId, { status: snapTournament.status, updatedAt: now });
  }

  // A restore keeps today's tournament type, and only couple tournaments have
  // per-team purses.
  const ownPurses = (await ctx.db.get(tournamentId))?.settings.format === "couple";
  for (const row of rows.teams) {
    if (!(await ctx.db.get(row._id))) {
      missing.teams++;
      continue;
    }
    await ctx.db.patch(row._id, {
      purseRemaining: row.purseRemaining,
      purseSpent: row.purseSpent,
      purseAdjustment: row.purseAdjustment,
      purse: ownPurses ? row.purse : undefined,
      updatedAt: now,
    });
  }

  const snapshotPlayers = rows.players;
  const tournament = await ctx.db.get(tournamentId);
  if (tournament) await restoreCouples(ctx, tournament, snapshotPlayers);
  const snapPlayers = new Map(snapshotPlayers.map((p) => [playerKey(p), p]));
  const players = await ctx.db
    .query("players")
    .withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId))
    .collect();
  for (const player of players) {
    const before = snapPlayers.get(playerKey(player));
    const target = before
      ? { auctionStatus: before.auctionStatus, teamId: before.teamId, soldPrice: before.soldPrice }
      : { auctionStatus: "pending" as const, teamId: undefined, soldPrice: undefined };
    if (
      player.auctionStatus !== target.auctionStatus ||
      player.teamId !== target.teamId ||
      player.soldPrice !== target.soldPrice
    ) {
      await ctx.db.patch(player._id, { ...target, updatedAt: now });
    }
  }

  const currentIds = new Map(players.map((p) => [playerKey(p), p._id]));
  missing.sales = snapshotPlayers
    .filter((p) => p.auctionStatus === "sold" && !currentIds.has(playerKey(p)))
    .map((p) => p.name);
  // A snapshot row's id -> that player's row now (unchanged when deleted since).
  const idsNow = new Map<string, Id<"players">>(
    snapshotPlayers.map((p) => [p._id, currentIds.get(playerKey(p)) ?? p._id]),
  );
  const idNow = (id: Id<"players">) => idsNow.get(id) ?? id;
  const withPlayerNow = <T extends Doc<"liveBids"> | Doc<"bids">>(row: T) => {
    const fields = withoutSystemFields(row);
    return { ...fields, playerId: idNow(fields.playerId) };
  };

  for (const room of rows.auctionRooms) {
    if (!(await ctx.db.get(room._id))) {
      missing.rooms++;
      continue;
    }
    await ctx.db.patch(room._id, {
      status: roomStatus(room.status),
      currentPlayerId: room.currentPlayerId && idNow(room.currentPlayerId),
      bidTimerEndsAt: undefined,
      pausedTimeRemaining: room.pausedTimeRemaining,
      auctionPhase: room.auctionPhase,
      roundNumber: room.roundNumber,
      unsoldQueue: room.unsoldQueue?.map(idNow),
      unsoldCursor: room.unsoldCursor,
      unsoldRoundTotal: room.unsoldRoundTotal,
      roundStalled: room.roundStalled,
      currentSetId: room.currentSetId,
      updatedAt: now,
    });
    const [liveBids, bids, events, pending] = await Promise.all([
      ctx.db.query("liveBids").withIndex("by_room", (q) => q.eq("auctionRoomId", room._id)).collect(),
      ctx.db.query("bids").withIndex("by_auction_room", (q) => q.eq("auctionRoomId", room._id)).collect(),
      ctx.db.query("auctionEvents").withIndex("by_room_timestamp", (q) => q.eq("auctionRoomId", room._id)).collect(),
      ctx.db
        .query("bidRequests")
        .withIndex("by_room_player_status", (q) => q.eq("auctionRoomId", room._id))
        .collect(),
    ]);
    await Promise.all([
      ...[...liveBids, ...bids, ...events].map((doc) => ctx.db.delete(doc._id)),
      ...pending
        .filter((r) => r.status === "pending")
        .map((r) => ctx.db.patch(r._id, { status: "superseded" as const, reason: "Snapshot restored" })),
    ]);
    const inRoom = <T extends { auctionRoomId: Id<"auctionRooms"> }>(list: T[]) => list.filter((r) => r.auctionRoomId === room._id);
    for (const row of inRoom(rows.liveBids)) await ctx.db.insert("liveBids", withPlayerNow(row));
    for (const row of inRoom(rows.bids)) await ctx.db.insert("bids", withPlayerNow(row));
    for (const row of inRoom(rows.auctionEvents)) {
      // data is v.any(): an event about a player names it by its row id then.
      const event = withoutSystemFields(row);
      const data: unknown = event.data;
      const remapped =
        isPlainObject(data) && typeof data.playerId === "string" ? { ...data, playerId: idNow(data.playerId as Id<"players">) } : data;
      await ctx.db.insert("auctionEvents", { ...event, data: remapped });
    }
  }

  const repricedTeams = await recomputeTeamPurses(ctx, tournamentId);
  await syncTournamentAuctionCounts(ctx, tournamentId);
  // Splits put back players who were there in the snapshot, so a restore is
  // allowed past the plan's player limit; the caller logs it (AUDIT 2026-12 F-04).
  const limits = tournament && planLimits(tournament);
  const overPlan = limits && players.length > limits.maxPlayers ? { players: players.length, maxPlayers: limits.maxPlayers } : undefined;
  return { missing, repricedTeams, overPlan };
}

/**
 * Rewind a tournament to a snapshot (e.g. after a mistaken restart). Owners
 * only, never while the auction is live, with the tournament name typed. A
 * snapshot of the current state is taken first, so a restore can be undone.
 * Rooms that were live in the snapshot come back paused.
 */
export const restoreSnapshot = mutation({
  args: { snapshotId: v.id("tournamentSnapshots"), confirmName: v.string() },
  handler: async (ctx, args) => {
    const snapshot = await ctx.db.get(args.snapshotId);
    if (!snapshot) throw new ConvexError("Snapshot not found");
    const owner = await requireTournamentRole(ctx, snapshot.tournamentId, OWNER_ONLY);
    const tournament = await ctx.db.get(snapshot.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const rooms = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", snapshot.tournamentId))
      .collect();
    if (rooms.some((r) => r.status === "live")) throw new ConvexError("Pause the auction before restoring a snapshot");
    if (!confirmsTournamentName(args.confirmName, tournament.name)) {
      throw new ConvexError(`Type the tournament name (${tournament.name}) to confirm the restore`);
    }

    assertFitsOneTransaction(restoreSize(snapshot, tournament), "restore");
    const undoSnapshotId = await takeSnapshot(ctx, snapshot.tournamentId, "before restore_snapshot", owner._id);
    const { missing, repricedTeams, overPlan } = await applySnapshot(ctx, snapshot, (status) => (status === "live" ? "paused" : status));
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "restore_snapshot",
      targetType: "tournament",
      targetId: snapshot.tournamentId,
      newData: { snapshotId: snapshot._id, reason: snapshot.reason, undoSnapshotId, missing, repricedTeams, ...(overPlan ? { overPlan } : {}) },
      tournamentId: snapshot.tournamentId,
    });
    return { success: true as const, undoSnapshotId, missing };
  },
});

// ── Rehearsal mode ───────────────────────────────────────────────────────────

/**
 * Start a practice auction: snapshot, then go live exactly like the real
 * start, flagged as a rehearsal (no WhatsApp; a banner on every screen).
 * Owners only, from a room that hasn't started.
 */
export const startRehearsal = mutation({
  args: { auctionRoomId: v.id("auctionRooms") },
  handler: async (ctx, args) => {
    const room = await ctx.db.get(args.auctionRoomId);
    if (!room) throw new ConvexError("Auction room not found");
    const owner = await requireTournamentRole(ctx, room.tournamentId, OWNER_ONLY);
    if (room.status !== "waiting") {
      throw new ConvexError("A rehearsal can only start in a room that hasn't started. Restart the auction first.");
    }
    const solosLeft = unmergedSolosMessage(await loadUnmergedSolos(ctx, room.tournamentId));
    if (solosLeft) throw new ConvexError(solosLeft);
    const snapshotId = await takeSnapshot(ctx, room.tournamentId, "before rehearsal", owner._id);
    await goLive(ctx, room);
    await ctx.db.patch(room._id, { rehearsal: true, rehearsalSnapshotId: snapshotId });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "start_rehearsal",
      targetType: "auction",
      targetId: room._id,
      newData: { snapshotId },
      tournamentId: room.tournamentId,
      auctionRoomId: room._id,
    });
    return { success: true as const, snapshotId };
  },
});

/** End the rehearsal: rewind everything to before it started. Owners only. */
export const endRehearsal = mutation({
  args: { auctionRoomId: v.id("auctionRooms") },
  handler: async (ctx, args) => {
    const room = await ctx.db.get(args.auctionRoomId);
    if (!room) throw new ConvexError("Auction room not found");
    const owner = await requireTournamentRole(ctx, room.tournamentId, OWNER_ONLY);
    if (!room.rehearsal || !room.rehearsalSnapshotId) throw new ConvexError("This room is not in a rehearsal");
    const snapshot = await ctx.db.get(room.rehearsalSnapshotId);
    if (!snapshot) throw new ConvexError("The rehearsal's snapshot is missing; use Restart instead");
    assertFitsOneTransaction(restoreSize(snapshot, await ctx.db.get(room.tournamentId)), "end the rehearsal");

    const { missing, repricedTeams, overPlan } = await applySnapshot(ctx, snapshot, () => "waiting");
    await ctx.db.patch(room._id, { rehearsal: undefined, rehearsalSnapshotId: undefined });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "end_rehearsal",
      targetType: "auction",
      targetId: room._id,
      newData: { snapshotId: snapshot._id, missing, repricedTeams, ...(overPlan ? { overPlan } : {}) },
      tournamentId: room.tournamentId,
      auctionRoomId: room._id,
    });
    return { success: true as const };
  },
});
