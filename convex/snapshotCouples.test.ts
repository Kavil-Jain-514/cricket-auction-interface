/// <reference types="vite/client" />
// Restoring a snapshot across a merge or split. Merging deletes the second
// player's row and splitting makes a new one, so rows can't be matched by id
// alone: a sale would be lost, or land on one member of a couple.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { restoreCouples } from "./coupleRows";
import type { MutationCtx } from "./_generated/server";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);
const OWNER = { email: "owner@test.com", subject: "owner|1" };
const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

/** A paused couple auction with solos Ravi (#1) and Priya (#2, registered), both pending. */
async function setup(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const ownerId = await ctx.db.insert("users", { email: OWNER.email, createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Couple Cup",
      createdBy: ownerId,
      status: "active",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 5, basePrice: 100_000, format: "couple" },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: ownerId, role: "owner", createdAt: now });
    const teamId = await ctx.db.insert("teams", {
      tournamentId,
      name: "Team A",
      ownerName: "o",
      purseRemaining: 1_000_000,
      purseSpent: 0,
      colorPrimary: "#111111",
      colorSecondary: "#222222",
      createdAt: now,
      updatedAt: now,
    });
    const solo = (name: string, playerNumber: number, gender: "male" | "female") =>
      ctx.db.insert("players", {
        tournamentId,
        name,
        phoneNumber: `980000000${playerNumber}`,
        role: ["Batter", "Wicket Keeper"],
        battingBowlingHand: "Right-handed",
        gender,
        ranking: 8,
        playerNumber,
        auctionStatus: "pending",
        createdAt: now,
        updatedAt: now,
      });
    const ravi = await solo("Ravi", 1, "male");
    const priya = await solo("Priya", 2, "female");
    const registrationId = await ctx.db.insert("registrations", {
      tournamentId,
      name: "Priya",
      role: ["Batter"],
      battingBowlingHand: "Right-handed",
      phoneNumber: "9800000002",
      consentWhatsApp: true,
      status: "approved",
      fee: 0,
      playerId: priya,
      createdAt: now,
    });
    const roomId = await ctx.db.insert("auctionRooms", {
      tournamentId,
      name: "Room",
      status: "paused",
      createdBy: ownerId,
      createdAt: now,
      updatedAt: now,
    });
    await syncTournamentAuctionCounts(ctx, tournamentId);
    return { tournamentId, teamId, ravi, priya, registrationId, roomId };
  });
}
type Fx = Awaited<ReturnType<typeof setup>>;

const as = (t: T) => t.withIdentity(OWNER);
const merge = (t: T, playerId: Id<"players">, partnerPlayerId: Id<"players">) =>
  as(t).mutation(api.players.mergeCouple, { playerId, partnerPlayerId });
const split = async (t: T, playerId: Id<"players">) => (await as(t).mutation(api.players.splitCouple, { playerId })).partnerId;
/** Restart resets everyone to pending and snapshots the state first; returns that snapshot. */
const restart = async (t: T, fx: Fx) => {
  await as(t).mutation(api.auctions.restartAuction, { auctionRoomId: fx.roomId, confirmName: "Couple Cup" });
  const snaps = await t.run((ctx) => ctx.db.query("tournamentSnapshots").collect());
  return snaps[snaps.length - 1]._id;
};
const restore = (t: T, snapshotId: Id<"tournamentSnapshots">) =>
  as(t).mutation(api.snapshots.restoreSnapshot, { snapshotId, confirmName: "Couple Cup" });
const players = (t: T) => t.run((ctx) => ctx.db.query("players").collect());
const byName = async (t: T, name: string) => (await players(t)).find((p) => p.name === name) as Doc<"players">;

/** Sold with a purse debit, bid history and a sale event, as finalizePlayerSale leaves it. */
async function sell(t: T, fx: Fx, playerId: Id<"players">, amount: number) {
  await t.run(async (ctx) => {
    await ctx.db.patch(playerId, { auctionStatus: "sold", teamId: fx.teamId, soldPrice: amount });
    const team = (await ctx.db.get(fx.teamId))!;
    await ctx.db.patch(fx.teamId, { purseSpent: team.purseSpent + amount, purseRemaining: team.purseRemaining - amount });
    await ctx.db.insert("bids", { auctionRoomId: fx.roomId, playerId, teamId: fx.teamId, amount, isFinal: true, timestamp: Date.now() });
    await ctx.db.insert("auctionEvents", { auctionRoomId: fx.roomId, type: "player_sold", data: { playerId, amount }, timestamp: Date.now() });
    await syncTournamentAuctionCounts(ctx, fx.tournamentId);
  });
}

async function expectConsistent(t: T, fx: Fx, spent: number) {
  expect(await t.run((ctx) => ctx.db.get(fx.teamId))).toMatchObject({ purseSpent: spent, purseRemaining: 1_000_000 - spent });
  expect(await as(t).query(api.auctions.getReconciliation, { tournamentId: fx.tournamentId })).toEqual({ ok: true, issues: [] });
  // No bid or sale event points at a row that no longer exists.
  await t.run(async (ctx) => {
    for (const bid of await ctx.db.query("bids").collect()) expect(await ctx.db.get(bid.playerId)).not.toBeNull();
    for (const e of await ctx.db.query("auctionEvents").collect()) {
      if (e.data?.playerId) expect(await ctx.db.get(e.data.playerId as Id<"players">)).not.toBeNull();
    }
  });
}

describe("restoring a snapshot across a merge or split", () => {
  test("solos sold in the snapshot and merged since: both come back, each with their own sale", async () => {
    const t = newTest();
    const fx = await setup(t);
    await sell(t, fx, fx.ravi, 200_000);
    await sell(t, fx, fx.priya, 300_000);
    const snap = await restart(t, fx);
    await merge(t, fx.ravi, fx.priya);

    const { undoSnapshotId, missing } = await restore(t, snap);
    expect(missing.sales).toEqual([]);
    expect(await players(t)).toHaveLength(2);
    expect(await byName(t, "Ravi")).toMatchObject({ auctionStatus: "sold", teamId: fx.teamId, soldPrice: 200_000, gender: "male" });
    const priya = await byName(t, "Priya");
    expect(priya).toMatchObject({ auctionStatus: "sold", teamId: fx.teamId, soldPrice: 300_000, playerNumber: 2, role: ["Batter", "Wicket Keeper"] });
    expect((await t.run((ctx) => ctx.db.get(fx.registrationId)))?.playerId).toBe(priya._id);
    await expectConsistent(t, fx, 500_000);

    // Undo: the couple is back, pending.
    await restore(t, undoSnapshotId);
    expect(await players(t)).toHaveLength(1);
    expect(await byName(t, "Ravi & Priya")).toMatchObject({ _id: fx.ravi, auctionStatus: "pending", partner: { name: "Priya" } });
    expect((await t.run((ctx) => ctx.db.get(fx.registrationId)))?.playerId).toBe(fx.ravi);
    await expectConsistent(t, fx, 0);

    // And the first snapshot still works, though Priya's row has been remade twice.
    await restore(t, snap);
    expect(await byName(t, "Priya")).toMatchObject({ auctionStatus: "sold", soldPrice: 300_000 });
    await expectConsistent(t, fx, 500_000);
  });

  test("a couple sold in the snapshot and split since: the couple comes back with its sale", async () => {
    const t = newTest();
    const fx = await setup(t);
    await merge(t, fx.ravi, fx.priya);
    await sell(t, fx, fx.ravi, 400_000);
    const snap = await restart(t, fx);
    await split(t, fx.ravi);

    await restore(t, snap);
    expect(await players(t)).toHaveLength(1);
    expect(await byName(t, "Ravi & Priya")).toMatchObject({
      _id: fx.ravi,
      auctionStatus: "sold",
      soldPrice: 400_000,
      partner: { name: "Priya", role: ["Batter", "Wicket Keeper"] },
    });
    expect((await t.run((ctx) => ctx.db.get(fx.registrationId)))?.playerId).toBe(fx.ravi);
    await expectConsistent(t, fx, 400_000);
  });

  test("split and merged the other way round since: the snapshot's couple comes back", async () => {
    const t = newTest();
    const fx = await setup(t);
    await merge(t, fx.ravi, fx.priya);
    await sell(t, fx, fx.ravi, 400_000);
    const snap = await restart(t, fx);
    const priya = await split(t, fx.ravi);
    await merge(t, priya, fx.ravi);

    await restore(t, snap);
    expect(await players(t)).toHaveLength(1);
    expect(await byName(t, "Ravi & Priya")).toMatchObject({ auctionStatus: "sold", soldPrice: 400_000, partner: { name: "Priya" } });
    await expectConsistent(t, fx, 400_000);
  });

  test("merged and split again since: the remade row still gets its sale back", async () => {
    const t = newTest();
    const fx = await setup(t);
    await sell(t, fx, fx.priya, 300_000);
    const snap = await restart(t, fx);
    await merge(t, fx.ravi, fx.priya);
    await split(t, fx.ravi);

    await restore(t, snap);
    expect(await byName(t, "Ravi")).toMatchObject({ auctionStatus: "pending" });
    expect(await byName(t, "Priya")).toMatchObject({ auctionStatus: "sold", soldPrice: 300_000 });
    await expectConsistent(t, fx, 300_000);
  });

  test("a couple that is the same in both is left alone, and one added since stays merged and pending", async () => {
    const t = newTest();
    const fx = await setup(t);
    await merge(t, fx.ravi, fx.priya);
    await sell(t, fx, fx.ravi, 400_000);
    const snap = await restart(t, fx);
    const [a, b] = await t.run(async (ctx) => {
      const { _id, _creationTime, mergedFrom: _m, partner: _p, ...row } = (await ctx.db.get(fx.ravi))!;
      return [
        await ctx.db.insert("players", { ...row, name: "Amit", phoneNumber: "9800000003", gender: "male", playerNumber: 3 }),
        await ctx.db.insert("players", { ...row, name: "Neha", phoneNumber: "9800000004", gender: "female", playerNumber: 4 }),
      ];
    });
    await merge(t, a, b);

    await restore(t, snap);
    expect((await players(t)).map((p) => [p.name, p.auctionStatus])).toEqual([
      ["Ravi & Priya", "sold"],
      ["Amit & Neha", "pending"],
    ]);
    await expectConsistent(t, fx, 400_000);
  });

  test("a partner added by hand since the split is never erased", async () => {
    const t = newTest();
    const fx = await setup(t);
    await merge(t, fx.ravi, fx.priya);
    await sell(t, fx, fx.ravi, 400_000);
    const snap = await restart(t, fx);
    await split(t, fx.ravi);
    await as(t).mutation(api.players.update, {
      id: fx.ravi,
      gender: null,
      role: ["Batter"],
      partner: { phoneNumber: "9800000009", role: ["Bowler"], battingBowlingHand: "Right-handed", ranking: 9 },
    });

    await restore(t, snap);
    expect(await byName(t, "Ravi")).toMatchObject({ auctionStatus: "sold", soldPrice: 400_000, partner: { phoneNumber: "9800000009" } });
    expect(await byName(t, "Priya")).toMatchObject({ auctionStatus: "pending" });
    await expectConsistent(t, fx, 400_000);
  });

  test("a sold player deleted since is reported, not dropped silently", async () => {
    const t = newTest();
    const fx = await setup(t);
    await sell(t, fx, fx.priya, 300_000);
    const snap = await restart(t, fx);
    await as(t).mutation(api.players.deletePlayer, { id: fx.priya });

    const { missing } = await restore(t, snap);
    expect(missing.sales).toEqual(["Priya"]);
    expect(await t.run((ctx) => ctx.db.get(fx.teamId))).toMatchObject({ purseSpent: 0, purseRemaining: 1_000_000 });
  });
});

/** Two more solos, Amit (#n) and Neha (#n+1), pending. */
async function addPair(t: T, fx: Fx, n: number) {
  return await t.run(async (ctx) => {
    const solo = (name: string, playerNumber: number, gender: "male" | "female") =>
      ctx.db.insert("players", {
        tournamentId: fx.tournamentId,
        name,
        phoneNumber: `98100000${String(playerNumber).padStart(2, "0")}`,
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        gender,
        ranking: 8,
        playerNumber,
        auctionStatus: "pending",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    return [await solo(`Amit ${n}`, n, "male"), await solo(`Neha ${n}`, n + 1, "female")] as const;
  });
}

/** ctx with its db.query calls counted per table. */
function countingQueries(ctx: MutationCtx) {
  const counts: Record<string, number> = {};
  const db = new Proxy(ctx.db, {
    get(target, prop) {
      if (prop === "query") {
        return (table: Parameters<typeof target.query>[0]) => {
          counts[table] = (counts[table] ?? 0) + 1;
          return target.query(table);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ctx: { ...ctx, db } as MutationCtx, counts };
}

describe("restore stays inside one transaction's limits (AUDIT 2026-12 F-03)", () => {
  test("splitting many couples reads the players once, not once per couple", async () => {
    const t = newTest();
    const fx = await setup(t);
    const pairs = [[fx.ravi, fx.priya] as const, await addPair(t, fx, 3), await addPair(t, fx, 5)];
    const before = await players(t);
    for (const [a, b] of pairs) await merge(t, a, b);

    const counts = await t.run(async (ctx) => {
      const counting = countingQueries(ctx);
      await restoreCouples(counting.ctx, (await ctx.db.get(fx.tournamentId))!, before);
      return counting.counts;
    });

    expect(await players(t)).toHaveLength(6);
    expect(counts.players).toBe(1);
  });

  test("merging many couples back reads the players and the teams once", async () => {
    const t = newTest();
    const fx = await setup(t);
    const pairs = [[fx.ravi, fx.priya] as const, await addPair(t, fx, 3), await addPair(t, fx, 5)];
    for (const [a, b] of pairs) await merge(t, a, b);
    const before = await players(t);
    for (const [a] of pairs) await split(t, a);

    const counts = await t.run(async (ctx) => {
      const counting = countingQueries(ctx);
      await restoreCouples(counting.ctx, (await ctx.db.get(fx.tournamentId))!, before);
      return counting.counts;
    });

    expect((await players(t)).map((p) => p.name).sort()).toEqual(["Amit 3 & Neha 3", "Amit 5 & Neha 5", "Ravi & Priya"]);
    expect(counts.players).toBe(1);
    expect(counts.teams ?? 0).toBeLessThanOrEqual(1);
  });

  test("the size check counts the couple work: a couple tournament near the limit is refused up front", async () => {
    const t = newTest();
    const fx = await setup(t);
    // 2 x (2,000 + 1,500) = 7,000 rows fits a standard restore; the couple pass
    // over the players takes it past the limit.
    const snapshotId = await t.run((ctx) =>
      ctx.db.insert("tournamentSnapshots", {
        tournamentId: fx.tournamentId,
        tournamentName: "Couple Cup",
        reason: "before restart_auction",
        counts: { players: 2_000, teams: 0, bids: 1_500, events: 0 },
        createdAt: Date.now(),
      }),
    );
    await expect(restore(t, snapshotId)).rejects.toThrow(/too large to restore/);
  });
});

describe("restore keeps the merge and split guards (AUDIT 2026-12 F-04)", () => {
  test("re-merging a couple whose first player is a captain now clears that captaincy", async () => {
    const t = newTest();
    const fx = await setup(t);
    await merge(t, fx.ravi, fx.priya);
    const snap = await restart(t, fx);
    await split(t, fx.ravi);
    await t.run((ctx) => ctx.db.patch(fx.teamId, { captainPlayerId: fx.ravi }));

    await restore(t, snap);

    expect(await byName(t, "Ravi & Priya")).toMatchObject({ _id: fx.ravi, partner: { name: "Priya" } });
    expect((await t.run((ctx) => ctx.db.get(fx.teamId)))?.captainPlayerId).toBeUndefined();
  });

  test("splitting past the plan's player limit is allowed (it puts back who was there) and logged", async () => {
    const t = newTest();
    const fx = await setup(t);
    await t.run((ctx) => ctx.db.patch(fx.tournamentId, { plan: { tier: "free", maxTeams: 4, maxPlayers: 2 } }));
    const snap = await restart(t, fx);
    await merge(t, fx.ravi, fx.priya);
    await addPair(t, fx, 3).then(([amit]) => t.run((ctx) => ctx.db.delete(amit))); // one new player: 2 rows again

    await restore(t, snap);

    expect(await players(t)).toHaveLength(3);
    const log = (await t.run((ctx) => ctx.db.query("auditLogs").collect())).find((l) => l.action === "restore_snapshot");
    expect(log?.newData).toMatchObject({ overPlan: { players: 3, maxPlayers: 2 } });
  });
});
