// convex/coupleRows.ts - The database side of merging two solo players into a
// couple and splitting them again. Shared by players:mergeCouple / splitCouple
// and snapshot restore, which puts couples back as they were in the snapshot.
//
// Merging deletes the second player's row and splitting creates a new one, so
// a player's row id changes. `originalId` on the new row keeps the first id:
// playerKey is the same for one person through any number of merges and splits.
// Callers check access, audit, and resync counts.
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { categoryFor } from "./bidRules";
import type { Partner } from "./validation";

type PlayerId = Id<"players">;
type Merged = NonNullable<Doc<"players">["mergedFrom"]>;

/** The same person's id through merges and splits. */
export const playerKey = (p: { _id: PlayerId; originalId?: PlayerId }): PlayerId => p.originalId ?? p._id;

/** playerKey of a merged couple's second player. */
export const partnerKey = (merged: Merged): PlayerId => merged.partnerPlayer.originalId ?? merged.partnerPlayer.playerId;

export const rolesOf = (role: Doc<"players">["role"]): string[] => (Array.isArray(role) ? role : [role]);

/** A couple records both genders or neither, so none is made up. */
export function coupleGenders(first: Doc<"players">, second: Doc<"players">) {
  return first.gender && second.gender ? { first: first.gender, second: second.gender } : undefined;
}

/** `second` as the couple's partner. */
export function partnerFrom(first: Doc<"players">, second: Doc<"players">): Partner {
  const hand = second.battingBowlingHand;
  return {
    name: second.name,
    photoUrl: second.photoUrl,
    gender: coupleGenders(first, second)?.second,
    phoneNumber: second.phoneNumber,
    age: second.age,
    role: rolesOf(second.role),
    // Legacy rows store "Left" / "Right".
    battingBowlingHand: hand === "Left" || hand === "Left-handed" ? "Left-handed" : "Right-handed",
    tshirtSize: second.tshirtSize,
    jerseyNumber: second.jerseyNumber,
    ranking: second.ranking,
  };
}

/**
 * Merge `second` into `first`'s row: it becomes "First & Second" with
 * `partner`, and `second`'s row is saved in mergedFrom and deleted. The
 * second's registration (if any) then belongs to the couple. Returns the name.
 */
export async function joinCouple(
  ctx: MutationCtx,
  first: Doc<"players">,
  second: Doc<"players">,
  partner: Partner = partnerFrom(first, second),
): Promise<string> {
  const registration = await ctx.db
    .query("registrations")
    .withIndex("by_player", (q) => q.eq("playerId", second._id))
    .first();
  if (registration) await ctx.db.patch(registration._id, { playerId: first._id });

  const {
    _id,
    _creationTime,
    tournamentId: _tournament,
    auctionStatus: _status,
    updatedAt: _updated,
    soldPrice: _price,
    teamId: _team,
    partner: _partner,
    mergedFrom: _merged,
    ...secondRow
  } = second;
  const name = `${first.name} & ${second.name}`;
  const now = Date.now();
  await ctx.db.patch(first._id, {
    name,
    gender: coupleGenders(first, second)?.first,
    partner,
    mergedFrom: {
      name: first.name,
      gender: first.gender,
      mergedAt: now,
      partnerPlayer: { ...secondRow, playerId: second._id, registrationId: registration?._id },
    },
    updatedAt: now,
  });
  await ctx.db.delete(second._id);
  return name;
}

/**
 * Undo joinCouple: the kept row is the first player again, and the second gets
 * a new pending row from what was saved, with any edits made to the partner
 * since, their old player number (or the next one if it was reused) and their
 * registration. `players` is every row of the tournament. Returns the new id.
 */
export async function separateCouple(
  ctx: MutationCtx,
  couple: Doc<"players"> & { partner: Partner; mergedFrom: Merged },
  tournament: Doc<"tournaments">,
  players: ReadonlyArray<Doc<"players">>,
): Promise<PlayerId> {
  const merged = couple.mergedFrom;
  const { playerId: _oldId, registrationId, ...saved } = merged.partnerPlayer;
  const numberTaken = players.some((p) => p.playerNumber === saved.playerNumber);
  const nextNumber = players.reduce((max, p) => Math.max(max, p.playerNumber || 0), 0) + 1;
  // Edits made to the partner while merged win over the saved copy. The
  // fields the couple carries are taken from it as they are, so one cleared
  // while merged stays cleared (spreading would bring the saved value back).
  const { name, photoUrl, gender } = couple.partner;
  const partner = couple.partner;
  const now = Date.now();
  const partnerId = await ctx.db.insert("players", {
    ...saved,
    phoneNumber: partner.phoneNumber ?? saved.phoneNumber,
    age: partner.age,
    role: partner.role,
    battingBowlingHand: partner.battingBowlingHand,
    tshirtSize: partner.tshirtSize,
    jerseyNumber: partner.jerseyNumber,
    ranking: partner.ranking,
    originalId: partnerKey(merged),
    name: name ?? saved.name,
    photoUrl: photoUrl ?? saved.photoUrl,
    // Not recorded on a couple merged without genders: keep the saved one.
    gender: gender ?? saved.gender,
    tournamentId: couple.tournamentId,
    playerNumber: saved.playerNumber !== undefined && numberTaken ? nextNumber : saved.playerNumber,
    // A category deleted meanwhile: fall back to the tournament's price.
    categoryId: categoryFor(saved.categoryId, tournament.settings.categories) ? saved.categoryId : undefined,
    auctionStatus: "pending",
    updatedAt: now,
  });
  await ctx.db.patch(couple._id, {
    name: merged.name,
    gender: merged.gender,
    partner: undefined,
    mergedFrom: undefined,
    updatedAt: now,
  });

  const registration = registrationId ? await ctx.db.get(registrationId) : null;
  if (registration && registration.playerId === couple._id) {
    await ctx.db.patch(registration._id, { playerId: partnerId });
  }
  return partnerId;
}

/**
 * Snapshot restore: make the tournament's couples the ones in the snapshot,
 * so each sale goes back to the entry it was made for. Couples merged since
 * are split and couples split since are merged again; both keep edits made
 * since. A couple of two players added after the snapshot is left alone.
 *
 * The players (and, if anything is merged, the teams) are read once and kept
 * current in memory: reading them again per couple would scan the tournament
 * once per couple and could pass Convex's per-transaction read limit
 * (AUDIT 2026-12 F-03; snapshots.ts restoreSize counts this pass). Like
 * players:mergeCouple, a re-merged couple is never left a team's captain
 * (F-04). Splits may take the tournament past its plan's player limit: they
 * put back players who were there in the snapshot, and applySnapshot reports it.
 */
export async function restoreCouples(
  ctx: MutationCtx,
  tournament: Doc<"tournaments">,
  snapshotPlayers: ReadonlyArray<Doc<"players">>,
): Promise<void> {
  const pairOf = (p: Doc<"players">) => (p.mergedFrom ? `${playerKey(p)}+${partnerKey(p.mergedFrom)}` : null);

  const snapshotRows = new Map(snapshotPlayers.map((p) => [playerKey(p), p]));
  const snapshotKeys = new Set(snapshotPlayers.flatMap((p) => [playerKey(p), ...(p.mergedFrom ? [partnerKey(p.mergedFrom)] : [])]));
  const snapshotPairs = new Set(snapshotPlayers.map(pairOf));

  const rows = new Map<PlayerId, Doc<"players">>(
    (
      await ctx.db
        .query("players")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", tournament._id))
        .collect()
    ).map((p) => [p._id, p]),
  );
  const reread = async (id: PlayerId) => {
    const row = await ctx.db.get(id);
    if (row) rows.set(id, row);
    else rows.delete(id);
  };

  for (const couple of [...rows.values()]) {
    const { partner, mergedFrom } = couple;
    if (!partner || !mergedFrom || snapshotPairs.has(pairOf(couple))) continue;
    if (!snapshotKeys.has(playerKey(couple)) && !snapshotKeys.has(partnerKey(mergedFrom))) continue;
    const partnerId = await separateCouple(ctx, { ...couple, partner, mergedFrom }, tournament, [...rows.values()]);
    await reread(couple._id);
    await reread(partnerId);
  }

  let teams: Doc<"teams">[] | null = null;
  const loadTeams = async () =>
    (teams ??= await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", tournament._id))
      .collect());
  /** A couple is never a team's captain (players:mergeCouple refuses both members). */
  const clearCaptaincy = async (ids: PlayerId[]) => {
    for (const team of await loadTeams()) {
      if (!team.captainPlayerId || !ids.includes(team.captainPlayerId)) continue;
      await ctx.db.patch(team._id, { captainPlayerId: undefined, updatedAt: Date.now() });
      team.captainPlayerId = undefined;
    }
  };

  const current = new Map([...rows.values()].map((p) => [playerKey(p), p]));
  for (const row of snapshotRows.values()) {
    if (!row.mergedFrom) continue;
    const first = current.get(playerKey(row));
    if (!first || first.mergedFrom) continue; // deleted since, or still this couple
    const second = current.get(partnerKey(row.mergedFrom));
    // Either has been given another partner by hand since: merging would erase them.
    if (first.partner || second?.partner) continue;
    if (second) {
      await clearCaptaincy([first._id, second._id]);
      await joinCouple(ctx, first, second);
      current.delete(partnerKey(row.mergedFrom));
    } else {
      // The second player was deleted since: the snapshot's copy is all there is.
      await clearCaptaincy([first._id]);
      await ctx.db.patch(first._id, {
        name: row.name,
        gender: row.gender,
        partner: row.partner,
        mergedFrom: row.mergedFrom,
        updatedAt: Date.now(),
      });
    }
  }
}
