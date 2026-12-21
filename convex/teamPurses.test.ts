/// <reference types="vite/client" />
// Variable team purses (teams:setTeamPurses): in a couple tournament the
// organiser can give each team its own purse instead of the base purse.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { teamPurseTotal } from "./bidRules";

// See auctions.test.ts for why _generated stays in the glob.
const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const ADMIN_IDENTITY = { email: "admin@test.com", subject: "admin|1" };

const SETTINGS: Doc<"tournaments">["settings"] = {
  basePurse: 1_000_000,
  minBidIncrement: 25_000,
  maxPlayersPerTeam: 5,
  basePrice: 100_000,
  format: "couple",
};

/** A couple tournament with two teams; Team A has bought one couple for 2L. */
async function setup(
  t: ReturnType<typeof convexTest>,
  opts: { format?: "standard" | "couple"; roomStatus?: "live" | "paused" | "waiting" } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminId = await ctx.db.insert("users", { email: ADMIN_IDENTITY.email, role: "admin", createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Couple Cup",
      createdBy: adminId,
      status: "active",
      settings: { ...SETTINGS, format: opts.format ?? "couple" },
      createdAt: now,
      updatedAt: now,
    });
    const team = (name: string, spent: number) =>
      ctx.db.insert("teams", {
        tournamentId,
        name,
        ownerName: "owner",
        purseRemaining: SETTINGS.basePurse - spent,
        purseSpent: spent,
        colorPrimary: "#111111",
        colorSecondary: "#222222",
        createdAt: now,
        updatedAt: now,
      });
    const teamA = await team("Team A", 200_000);
    const teamB = await team("Team B", 0);
    await ctx.db.insert("players", {
      tournamentId,
      name: "Sold Couple",
      age: 30,
      role: ["Batter"],
      battingBowlingHand: "Right-handed",
      auctionStatus: "sold",
      teamId: teamA,
      soldPrice: 200_000,
      createdAt: now,
      updatedAt: now,
    });
    let roomId: Id<"auctionRooms"> | undefined;
    if (opts.roomStatus) {
      roomId = await ctx.db.insert("auctionRooms", {
        tournamentId,
        name: "Room 1",
        status: opts.roomStatus,
        createdBy: adminId,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { tournamentId, teamA, teamB, roomId };
  });
}

const get = (t: ReturnType<typeof convexTest>, id: Id<"teams">) => t.run((ctx) => ctx.db.get(id));

describe("teams:setTeamPurses", () => {
  test("gives each team its own purse and keeps remaining + spent equal to it", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, teamB } = await setup(t);

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, {
      tournamentId,
      purses: [
        { teamId: teamA, purse: 1_500_000 },
        { teamId: teamB, purse: 800_000 },
      ],
    });

    const a = await get(t, teamA);
    const b = await get(t, teamB);
    expect(a).toMatchObject({ purse: 1_500_000, purseSpent: 200_000, purseRemaining: 1_300_000 });
    expect(b).toMatchObject({ purse: 800_000, purseSpent: 0, purseRemaining: 800_000 });
    expect(teamPurseTotal(SETTINGS.basePurse, a!)).toBe(1_500_000);

    const logs = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(logs.filter((l) => l.action === "set_team_purse")).toHaveLength(2);
  });

  test("null puts a team back on the base purse", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA } = await setup(t);
    const as = t.withIdentity(ADMIN_IDENTITY);

    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: 1_500_000 }] });
    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: null }] });

    const a = await get(t, teamA);
    expect(a?.purse).toBeUndefined();
    expect(a?.purseRemaining).toBe(800_000);
  });

  test("keeps purse adjustments on top of the team's own purse", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA } = await setup(t);
    const as = t.withIdentity(ADMIN_IDENTITY);
    await as.mutation(api.admin.adjustTeamPurse, { teamId: teamA, amount: -50_000, reason: "Penalty" });

    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: 1_500_000 }] });

    // 15L own purse − 50k penalty − 2L spent
    expect((await get(t, teamA))?.purseRemaining).toBe(1_250_000);
  });

  test("is only for couple tournaments", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA } = await setup(t, { format: "standard" });
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, {
        tournamentId,
        purses: [{ teamId: teamA, purse: 1_500_000 }],
      }),
    ).rejects.toThrow(/couple tournaments/);
  });

  test.each(["live", "paused"] as const)("is refused while the auction is %s", async (roomStatus) => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA } = await setup(t, { roomStatus });
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, {
        tournamentId,
        purses: [{ teamId: teamA, purse: 1_500_000 }],
      }),
    ).rejects.toThrow(/locked while the auction is running/);
  });

  test("refuses a purse below what the team has already spent, changing nothing", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, teamB } = await setup(t);
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, {
        tournamentId,
        purses: [
          { teamId: teamB, purse: 900_000 },
          { teamId: teamA, purse: 150_000 },
        ],
      }),
    ).rejects.toThrow(/Team A has already spent/);
    expect((await get(t, teamB))?.purse).toBeUndefined();
  });

  test.each([
    ["zero", 0],
    ["a fraction of a rupee", 500_000.5],
    ["more than ₹100 Cr", 1_000_000_001],
  ])("refuses %s", async (_label, purse) => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamB } = await setup(t);
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamB, purse }] }),
    ).rejects.toThrow(/A team purse/);
  });

  test("refuses a team from another tournament", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    const other = await setup(t);
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.teams.setTeamPurses, {
        tournamentId,
        purses: [{ teamId: other.teamB, purse: 900_000 }],
      }),
    ).rejects.toThrow(/not in this tournament/);
  });
});

describe("a team's own purse elsewhere", () => {
  test("changing the base purse leaves teams with their own purse alone", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, teamB } = await setup(t);
    const as = t.withIdentity(ADMIN_IDENTITY);
    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: 1_500_000 }] });

    await as.mutation(api.tournaments.update, { id: tournamentId, settings: { ...SETTINGS, basePurse: 2_000_000 } });

    expect((await get(t, teamA))?.purseRemaining).toBe(1_300_000);
    expect((await get(t, teamB))?.purseRemaining).toBe(2_000_000);
  });

  test("reconciliation checks a team against its own purse", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA } = await setup(t);
    const as = t.withIdentity(ADMIN_IDENTITY);
    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: 1_500_000 }] });

    const { issues } = await as.query(api.auctions.getReconciliation, { tournamentId });
    expect(issues.filter((i) => i.kind === "purse_total")).toEqual([]);
  });

  test("restarting the auction refills a team to its own purse", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, roomId } = await setup(t, { roomStatus: "waiting" });
    const as = t.withIdentity(ADMIN_IDENTITY);
    await as.mutation(api.teams.setTeamPurses, { tournamentId, purses: [{ teamId: teamA, purse: 1_500_000 }] });

    await as.mutation(api.auctions.restartAuction, { auctionRoomId: roomId!, confirmName: "Couple Cup" });

    expect(await get(t, teamA)).toMatchObject({ purse: 1_500_000, purseSpent: 0, purseRemaining: 1_500_000 });
  });
});

describe("switching a couple tournament to standard", () => {
  /** Team A on its own ₹15L purse with a ₹50k penalty, nobody entered yet (the type is fixed after that). */
  async function setupNoEntries(t: ReturnType<typeof convexTest>) {
    const fx = await setup(t);
    await t.run(async (ctx) => {
      for (const p of await ctx.db.query("players").collect()) await ctx.db.delete(p._id);
      await ctx.db.patch(fx.teamA, { purseSpent: 0, purseRemaining: SETTINGS.basePurse });
    });
    const as = t.withIdentity(ADMIN_IDENTITY);
    await as.mutation(api.teams.setTeamPurses, { tournamentId: fx.tournamentId, purses: [{ teamId: fx.teamA, purse: 1_500_000 }] });
    await as.mutation(api.admin.adjustTeamPurse, { teamId: fx.teamA, amount: -50_000, reason: "Penalty" });
    return { ...fx, as };
  }

  test("puts every team back on the base purse, keeps adjustments, and logs it", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, teamB, as } = await setupNoEntries(t);
    await as.mutation(api.tournaments.update, { id: tournamentId, settings: { ...SETTINGS, format: "standard" } });

    const a = await get(t, teamA);
    expect(a?.purse).toBeUndefined();
    expect(a).toMatchObject({ purseSpent: 0, purseRemaining: 950_000, purseAdjustment: -50_000 });
    expect(await get(t, teamB)).toMatchObject({ purseRemaining: 1_000_000 });
    const { issues } = await as.query(api.auctions.getReconciliation, { tournamentId });
    expect(issues.filter((i) => i.kind === "purse_total")).toEqual([]);
    const logs = (await t.run((ctx) => ctx.db.query("auditLogs").collect())).filter((l) => l.action === "set_team_purse");
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ targetId: teamA, previousData: { purse: 1_500_000 }, newData: { purse: null, purseRemaining: 950_000 } });
  });

  test("with a new base purse in the same save, teams get the new one", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, teamB, as } = await setupNoEntries(t);
    await as.mutation(api.tournaments.update, { id: tournamentId, settings: { ...SETTINGS, basePurse: 2_000_000, format: "standard" } });
    expect(await get(t, teamA)).toMatchObject({ purseRemaining: 1_950_000 });
    expect((await get(t, teamA))?.purse).toBeUndefined();
    expect(await get(t, teamB)).toMatchObject({ purseRemaining: 2_000_000 });
  });

  test("restoring a snapshot from before the switch doesn't bring a team's own purse back", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId, teamA, as } = await setupNoEntries(t);
    const auctionRoomId = await as.mutation(api.auctions.createAuctionRoom, { tournamentId, name: "Room" });
    await as.mutation(api.auctions.restartAuction, { auctionRoomId, confirmName: "Couple Cup" });
    await as.mutation(api.tournaments.update, { id: tournamentId, settings: { ...SETTINGS, format: "standard" } });
    const [snap] = await t.run((ctx) => ctx.db.query("tournamentSnapshots").collect());

    await as.mutation(api.snapshots.restoreSnapshot, { snapshotId: snap._id, confirmName: "Couple Cup" });
    expect((await get(t, teamA))?.purse).toBeUndefined();
    const { issues } = await as.query(api.auctions.getReconciliation, { tournamentId });
    expect(issues.filter((i) => i.kind === "purse_total")).toEqual([]);
  });
});
