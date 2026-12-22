/// <reference types="vite/client" />
// AUDIT 2026-12 F-15: snapshot rows are checked against today's schema once,
// when a restore reads them, instead of being cast and trusted.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { ConvexError } from "convex/values";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { narrowSnapshotRows } from "./snapshotRows";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);
const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

const OWNER = { email: "owner@test.com", subject: "owner|1" };

const player = (fields: Record<string, unknown> = {}) => ({
  _id: "p1",
  _creationTime: 1,
  tournamentId: "t1",
  name: "Ravi",
  role: ["Batter"],
  battingBowlingHand: "Right-handed",
  auctionStatus: "pending",
  phoneNumber: "9876543210",
  createdAt: 1,
  updatedAt: 1,
  ...fields,
});

describe("narrowSnapshotRows", () => {
  test("a row matching today's schema comes back as it was", () => {
    expect(narrowSnapshotRows("players", [player()])).toEqual([player()]);
  });

  test("a snapshot from before an optional field existed is fine", () => {
    // mergedFrom / originalId came later; older snapshots simply lack them.
    const [row] = narrowSnapshotRows("players", [player()]);
    expect(row.mergedFrom).toBeUndefined();
    expect(row.originalId).toBeUndefined();
  });

  test("fields today's schema no longer has are dropped, also inside nested objects", () => {
    const old = player({
      legacyField: "gone",
      partner: { name: "Asha", phoneNumber: "9000000001", role: ["Bowler"], battingBowlingHand: "Right-handed", oldNote: "x" },
    });
    const [row] = narrowSnapshotRows("players", [old]);
    expect(row).not.toHaveProperty("legacyField");
    expect(row.partner).toEqual({ name: "Asha", phoneNumber: "9000000001", role: ["Bowler"], battingBowlingHand: "Right-handed" });
  });

  test("a row that doesn't fit today's schema is refused, naming the table and field", () => {
    expect(() => narrowSnapshotRows("players", [player({ auctionStatus: "withdrawn" })])).toThrow(ConvexError);
    expect(() => narrowSnapshotRows("players", [player({ auctionStatus: "withdrawn" })])).toThrow(/players.*auctionStatus/);
    expect(() => narrowSnapshotRows("teams", [{ _id: "t", _creationTime: 1, name: "A" }])).toThrow(/teams.*tournamentId/);
    expect(() => narrowSnapshotRows("players", [player({ soldPrice: "lots" })])).toThrow(/players.*soldPrice/);
  });

  test("allowMissing: a missing field passes, a wrong one still doesn't", () => {
    const { battingBowlingHand: _dropped, ...noHand } = player();
    expect(narrowSnapshotRows("players", [noHand], { allowMissing: true })).toEqual([noHand]);
    expect(() => narrowSnapshotRows("players", [noHand])).toThrow(/players.*battingBowlingHand/);
    expect(() => narrowSnapshotRows("players", [player({ auctionStatus: 3 })], { allowMissing: true })).toThrow(/auctionStatus/);
  });

  test("the tournament table is the tournaments schema", () => {
    expect(() => narrowSnapshotRows("tournament", [{ _id: "t1", _creationTime: 1, name: "Cup" }])).toThrow(/tournament.*createdBy/);
  });
});

/** Owner, two teams, three pending players, a waiting room. */
async function setup(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const ownerId = await ctx.db.insert("users", { email: OWNER.email, createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Ops Cup",
      createdBy: ownerId,
      status: "setup",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 3, basePrice: 100_000, bidTimerSeconds: 0 },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: ownerId, role: "owner", createdAt: now });
    const teams: Id<"teams">[] = [];
    for (const name of ["A", "B"]) {
      teams.push(
        await ctx.db.insert("teams", {
          tournamentId,
          name,
          ownerName: "o",
          purseRemaining: 1_000_000,
          purseSpent: 0,
          colorPrimary: "#111111",
          colorSecondary: "#222222",
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    for (const name of ["P1", "P2", "P3"]) {
      await ctx.db.insert("players", {
        tournamentId,
        name,
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        auctionStatus: "pending",
        phoneNumber: "9876543210",
        createdAt: now,
        updatedAt: now,
      });
    }
    const roomId = await ctx.db.insert("auctionRooms", {
      tournamentId,
      name: "Room",
      status: "waiting",
      createdBy: ownerId,
      createdAt: now,
      updatedAt: now,
    });
    await syncTournamentAuctionCounts(ctx, tournamentId);
    return { tournamentId, teams, roomId };
  });
}

/** Sell one player to team A, then restart: the "before restart" snapshot holds the sale. */
async function snapshotWithASale(t: T) {
  const fx = await setup(t);
  const asOwner = t.withIdentity(OWNER);
  await asOwner.mutation(api.auctions.startAuction, { auctionRoomId: fx.roomId });
  await asOwner.mutation(api.auctions.startNextPlayer, { auctionRoomId: fx.roomId });
  await asOwner.mutation(api.auctions.placeBid, { auctionRoomId: fx.roomId, teamId: fx.teams[0], amount: 200_000 });
  await asOwner.mutation(api.auctions.finalizePlayerSale, { auctionRoomId: fx.roomId });
  await asOwner.mutation(api.auctions.pauseAuction, { auctionRoomId: fx.roomId });
  await asOwner.mutation(api.auctions.restartAuction, { auctionRoomId: fx.roomId, confirmName: "Ops Cup" });
  const snapshotId = await t.run(
    async (ctx) => (await ctx.db.query("tournamentSnapshots").collect()).find((s) => s.reason === "before restart_auction")!._id,
  );
  return { ...fx, asOwner, snapshotId };
}

/** Rewrite every row of one table in a stored snapshot, as an older version might have written it. */
async function editSnapshotRows(
  t: T,
  snapshotId: Id<"tournamentSnapshots">,
  table: string,
  edit: (row: Record<string, unknown>) => Record<string, unknown>,
) {
  await t.run(async (ctx) => {
    const chunks = await ctx.db
      .query("snapshotChunks")
      .withIndex("by_snapshot", (q) => q.eq("snapshotId", snapshotId))
      .collect();
    for (const chunk of chunks.filter((c) => c.table === table)) {
      await ctx.db.patch(chunk._id, { rows: (chunk.rows as Record<string, unknown>[]).map(edit) });
    }
  });
}

describe("restoring a snapshot taken by an older version", () => {
  test("rows with fields since removed from the schema still restore", async () => {
    const t = newTest();
    const { asOwner, snapshotId } = await snapshotWithASale(t);
    await editSnapshotRows(t, snapshotId, "bids", (row) => ({ ...row, legacyBidSource: "console" }));
    await editSnapshotRows(t, snapshotId, "auctionEvents", (row) => ({ ...row, legacySeq: 1 }));

    const res = await asOwner.mutation(api.snapshots.restoreSnapshot, { snapshotId, confirmName: "Ops Cup" });
    expect(res).toMatchObject({ success: true });
    const bids = await t.run((ctx) => ctx.db.query("bids").collect());
    expect(bids).toHaveLength(1);
    expect(bids[0]).not.toHaveProperty("legacyBidSource");
  });

  test("a patched table's row may lack a field made required since: restore only copies some fields", async () => {
    const t = newTest();
    const { asOwner, snapshotId, teams } = await snapshotWithASale(t);
    await editSnapshotRows(t, snapshotId, "teams", ({ colorPrimary: _dropped, ...row }) => row);

    await asOwner.mutation(api.snapshots.restoreSnapshot, { snapshotId, confirmName: "Ops Cup" });
    expect(await t.run((ctx) => ctx.db.get(teams[0]))).toMatchObject({ purseSpent: 200_000, colorPrimary: "#111111" });
  });

  test("a re-inserted table's row must be whole", async () => {
    const t = newTest();
    const { asOwner, snapshotId } = await snapshotWithASale(t);
    await editSnapshotRows(t, snapshotId, "bids", ({ amount: _dropped, ...row }) => row);
    await expect(asOwner.mutation(api.snapshots.restoreSnapshot, { snapshotId, confirmName: "Ops Cup" })).rejects.toThrow(
      /snapshot.*bids.*amount/,
    );
  });

  test("a row that no longer fits is refused with a clear message, and nothing changes", async () => {
    const t = newTest();
    const { asOwner, snapshotId, teams } = await snapshotWithASale(t);
    await editSnapshotRows(t, snapshotId, "teams", (row) => ({ ...row, purseSpent: "200000" }));

    await expect(asOwner.mutation(api.snapshots.restoreSnapshot, { snapshotId, confirmName: "Ops Cup" })).rejects.toThrow(
      /snapshot.*teams.*purseSpent/,
    );
    const team = await t.run((ctx) => ctx.db.get(teams[0]));
    expect(team).toMatchObject({ purseSpent: 0, purseRemaining: 1_000_000 });
    const sold = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.auctionStatus === "sold"),
    );
    expect(sold).toHaveLength(0);
  });
});
