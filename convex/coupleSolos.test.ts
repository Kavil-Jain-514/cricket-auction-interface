/// <reference types="vite/client" />
// Couple tournaments auction couples only: a solo entry nobody merged yet
// can't start an auction, be drawn or sold, or be left behind when it ends.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const ADMIN_IDENTITY = { email: "admin@test.com", subject: "admin|1" };
const VIEWER_IDENTITY = { email: "viewer@test.com", subject: "viewer|1" };

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;
type Entry = Partial<Doc<"players">> & { name: string };

const partner = { phoneNumber: "9000000001", role: ["Bowler"], battingBowlingHand: "Right-handed" as const, ranking: 8 };
const couple = (name: string, fields: Partial<Doc<"players">> = {}): Entry => ({ name, ranking: 8, partner, ...fields });
const solo = (name: string, fields: Partial<Doc<"players">> = {}): Entry => ({ name, ranking: 8, gender: "male", ...fields });

async function setup(
  t: T,
  opts: {
    entries: Entry[];
    format?: "standard" | "couple";
    status?: Doc<"auctionRooms">["status"];
    room?: Partial<Doc<"auctionRooms">>;
    maxPlayersPerTeam?: number;
  },
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminId = await ctx.db.insert("users", { email: ADMIN_IDENTITY.email, role: "admin", createdAt: now });
    await ctx.db.insert("users", { email: VIEWER_IDENTITY.email, role: "user", createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Couple Cup",
      createdBy: adminId,
      status: "setup",
      settings: {
        basePurse: 1_000_000,
        minBidIncrement: 25_000,
        maxPlayersPerTeam: opts.maxPlayersPerTeam ?? 5,
        basePrice: 100_000,
        format: opts.format ?? "couple",
      },
      createdAt: now,
      updatedAt: now,
    });
    const teamId = await ctx.db.insert("teams", {
      tournamentId,
      name: "Team A",
      ownerName: "Owner",
      purseRemaining: 1_000_000,
      purseSpent: 0,
      colorPrimary: "#111111",
      colorSecondary: "#222222",
      createdAt: now,
      updatedAt: now,
    });
    const ids: Record<string, Id<"players">> = {};
    for (const [i, entry] of opts.entries.entries()) {
      ids[entry.name] = await ctx.db.insert("players", {
        tournamentId,
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        auctionStatus: "pending",
        phoneNumber: `980000000${i}`,
        playerNumber: i + 1,
        createdAt: now,
        updatedAt: now,
        ...entry,
        ...(entry.auctionStatus === "sold" ? { teamId, soldPrice: 100_000 } : {}),
      });
    }
    const sold = opts.entries.filter((e) => e.auctionStatus === "sold").length * 100_000;
    await ctx.db.patch(teamId, { purseRemaining: 1_000_000 - sold, purseSpent: sold });
    const auctionRoomId = await ctx.db.insert("auctionRooms", {
      tournamentId,
      name: "Room",
      status: opts.status ?? "live",
      createdBy: adminId,
      createdAt: now,
      updatedAt: now,
      ...opts.room,
    });
    return { tournamentId, teamId, auctionRoomId, ids };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN_IDENTITY);
const roomOf = (t: T, id: Id<"auctionRooms">) => t.run((ctx) => ctx.db.get(id));
const playerOf = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));

describe("starting an auction with solos nobody merged", () => {
  test("startAuction refuses and names them; nothing starts and no snapshot is taken", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, {
      status: "waiting",
      entries: [couple("Amit"), solo("Ravi"), solo("Arjun"), solo("Kiran")],
    });
    expect(await asAdmin(t).mutation(api.auctions.startAuction, { auctionRoomId })).toEqual({
      success: false,
      reason: "3 players aren't in a couple yet: Ravi, Arjun, Kiran. Merge them first.",
    });
    expect((await roomOf(t, auctionRoomId))?.status).toBe("waiting");
    expect(await t.run((ctx) => ctx.db.query("tournamentSnapshots").collect())).toHaveLength(0);
  });

  test("the last one has nobody to merge with: says to add a partner or remove them", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, { status: "waiting", entries: [couple("Amit"), solo("Ravi")] });
    const res = await asAdmin(t).mutation(api.auctions.startAuction, { auctionRoomId });
    expect(res).toMatchObject({ success: false, reason: expect.stringMatching(/^1 player isn't in a couple yet: Ravi\. .*partner.*remove/) });
  });

  test("a long list is cut short", async () => {
    const t = newTest();
    const entries = Array.from({ length: 8 }, (_, i) => solo(`P${i + 1}`));
    const { auctionRoomId } = await setup(t, { status: "waiting", entries });
    const res = await asAdmin(t).mutation(api.auctions.startAuction, { auctionRoomId });
    expect(res).toMatchObject({ success: false, reason: expect.stringContaining("P1, P2, P3, P4, P5 and 3 more") });
  });

  test("a rehearsal is refused the same way", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, { status: "waiting", entries: [solo("Ravi"), solo("Arjun")] });
    await expect(asAdmin(t).mutation(api.snapshots.startRehearsal, { auctionRoomId })).rejects.toThrow(
      /2 players aren't in a couple yet: Ravi, Arjun/,
    );
    expect(await roomOf(t, auctionRoomId)).toMatchObject({ status: "waiting" });
  });

  test("starts once they are merged; a solo captain doesn't count", async () => {
    const t = newTest();
    const { auctionRoomId, teamId, ids } = await setup(t, {
      status: "waiting",
      entries: [solo("Ravi"), solo("Arjun"), solo("Captain")],
    });
    await t.run((ctx) => ctx.db.patch(teamId, { captainPlayerId: ids.Captain }));
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: ids.Ravi, partnerPlayerId: ids.Arjun });
    expect(await asAdmin(t).mutation(api.auctions.startAuction, { auctionRoomId })).toEqual({ success: true });
  });

  test("standard tournaments are unaffected", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, { format: "standard", status: "waiting", entries: [{ name: "Ravi" }] });
    expect(await asAdmin(t).mutation(api.auctions.startAuction, { auctionRoomId })).toEqual({ success: true });
    expect(await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId })).toMatchObject({
      success: true,
      player: { name: "Ravi" },
    });
  });
});

describe("solos in a live couple auction", () => {
  test("the draw skips them", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, {
      entries: [solo("S1"), solo("S2"), solo("S3"), solo("S4"), solo("S5"), solo("S6"), couple("Amit")],
    });
    expect(await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId })).toMatchObject({
      success: true,
      player: { name: "Amit" },
    });
  });

  test("the unsold round skips them", async () => {
    const t = newTest();
    const { auctionRoomId, ids } = await setup(t, {
      entries: [solo("Ravi", { auctionStatus: "unsold" }), couple("Amit", { auctionStatus: "unsold" })],
    });
    await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId });
    expect((await roomOf(t, auctionRoomId))?.unsoldQueue).toEqual([ids.Amit]);
  });

  test("the auction can't finish while one is left; merging lets it go on", async () => {
    const t = newTest();
    const { auctionRoomId, ids } = await setup(t, {
      entries: [couple("Amit", { auctionStatus: "sold" }), solo("Ravi"), solo("Arjun")],
    });
    const res = await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId });
    expect(res).toMatchObject({ success: false, completed: false, reason: expect.stringContaining("Ravi, Arjun") });
    expect((await roomOf(t, auctionRoomId))?.status).toBe("live");

    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: ids.Ravi, partnerPlayerId: ids.Arjun });
    expect(await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId })).toMatchObject({
      success: true,
      player: { name: "Ravi & Arjun" },
    });
  });

  test("removing the last one lets it finish", async () => {
    const t = newTest();
    const { auctionRoomId, ids } = await setup(t, { entries: [couple("Amit", { auctionStatus: "sold" }), solo("Ravi")] });
    await asAdmin(t).mutation(api.players.deletePlayer, { id: ids.Ravi });
    expect(await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId })).toMatchObject({ completed: true });
  });

  // AUDIT 2026-12 F-13: once every squad is full no team can buy a solo, so
  // they no longer hold the auction open; the completion names them instead.
  test("full squads end it anyway, naming the solos left in the result and the audit log", async () => {
    const t = newTest();
    const { auctionRoomId, tournamentId, ids } = await setup(t, {
      maxPlayersPerTeam: 1,
      entries: [couple("Amit", { auctionStatus: "sold" }), solo("Ravi"), solo("Arjun", { auctionStatus: "unsold" })],
    });
    expect(await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId })).toMatchObject({
      success: true,
      completed: true,
      leftOverSolos: ["Ravi", "Arjun"],
    });
    expect((await roomOf(t, auctionRoomId))?.status).toBe("completed");
    // Nobody is dropped: they stay as they were for the organiser to sort out.
    expect((await playerOf(t, ids.Ravi))?.auctionStatus).toBe("pending");
    expect((await playerOf(t, ids.Arjun))?.auctionStatus).toBe("unsold");
    const log = await t.run((ctx) =>
      ctx.db
        .query("auditLogs")
        .filter((q) => q.and(q.eq(q.field("tournamentId"), tournamentId), q.eq(q.field("action"), "complete_auction")))
        .first(),
    );
    expect(log?.newData).toEqual({ reason: "all squads full", leftOverSolos: ["Ravi", "Arjun"] });
  });

  test("without solos, a full-squads finish lists nobody", async () => {
    const t = newTest();
    const { auctionRoomId } = await setup(t, { maxPlayersPerTeam: 1, entries: [couple("Amit", { auctionStatus: "sold" })] });
    const res = await asAdmin(t).mutation(api.auctions.startNextPlayer, { auctionRoomId });
    expect(res).toMatchObject({ success: true, completed: true });
    expect(res).not.toHaveProperty("leftOverSolos");
  });

  test("a stalled round can't be ended past them, and the message says how to merge an unsold one", async () => {
    const t = newTest();
    const { auctionRoomId, ids } = await setup(t, {
      room: { roundStalled: true, auctionPhase: "unsold", roundNumber: 2 },
      entries: [couple("Amit", { auctionStatus: "unsold" }), solo("Ravi", { auctionStatus: "unsold" }), solo("Arjun")],
    });
    for (const action of ["end", "finalizeUnsold"] as const) {
      expect(await asAdmin(t).mutation(api.auctions.resolveStalledRound, { auctionRoomId, action })).toMatchObject({
        success: false,
        reason: expect.stringMatching(/Arjun, Ravi|Ravi, Arjun/),
      });
    }
    expect(await roomOf(t, auctionRoomId)).toMatchObject({ status: "live", roundStalled: true });
    expect((await playerOf(t, ids.Amit))?.auctionStatus).toBe("unsold");

    const res = await asAdmin(t).mutation(api.auctions.resolveStalledRound, { auctionRoomId, action: "end" });
    expect(res).toMatchObject({ reason: expect.stringMatching(/Ravi.*back to pending/) });

    expect(await asAdmin(t).mutation(api.auctions.resolveStalledRound, { auctionRoomId, action: "continue" })).toMatchObject({ success: true });
    expect((await roomOf(t, auctionRoomId))?.unsoldQueue).toEqual([ids.Amit]);
  });

  test("a correction can't sell one, but one already sold can still be corrected", async () => {
    const t = newTest();
    const { teamId, ids } = await setup(t, { entries: [solo("Ravi"), solo("Sold", { auctionStatus: "sold" })] });
    await expect(
      asAdmin(t).mutation(api.admin.updatePlayerStatus, { playerId: ids.Ravi, newStatus: "sold", teamId, soldPrice: 100_000 }),
    ).rejects.toThrow(/Ravi isn't in a couple yet/);
    await expect(
      asAdmin(t).mutation(api.admin.reassignPlayer, { playerId: ids.Ravi, newTeamId: teamId, newSoldPrice: 100_000 }),
    ).rejects.toThrow(/Ravi isn't in a couple yet/);
    expect(await playerOf(t, ids.Ravi)).toMatchObject({ auctionStatus: "pending" });
    expect(await t.run((ctx) => ctx.db.get(teamId))).toMatchObject({ purseRemaining: 900_000, purseSpent: 100_000 });

    await asAdmin(t).mutation(api.admin.reassignPlayer, { playerId: ids.Sold, newTeamId: teamId, newSoldPrice: 150_000 });
    expect(await playerOf(t, ids.Sold)).toMatchObject({ auctionStatus: "sold", soldPrice: 150_000 });
  });
});

describe("auctions.getUnmergedSolos", () => {
  test("lists the solos still in the pool for the console", async () => {
    const t = newTest();
    const { tournamentId, teamId, ids } = await setup(t, {
      entries: [couple("Amit"), solo("Ravi"), solo("Unsold", { auctionStatus: "unsold" }), solo("Sold", { auctionStatus: "sold" }), solo("Captain")],
    });
    await t.run((ctx) => ctx.db.patch(teamId, { captainPlayerId: ids.Captain }));
    const res = await asAdmin(t).query(api.auctions.getUnmergedSolos, { tournamentId });
    expect(res.playerIds).toEqual([ids.Ravi, ids.Unsold]);
    expect(res.message).toContain("2 players aren't in a couple yet: Ravi, Unsold");
  });

  test("empty when everyone is in a couple, and for a standard tournament", async () => {
    const t = newTest();
    const { tournamentId } = await setup(t, { entries: [couple("Amit")] });
    expect(await asAdmin(t).query(api.auctions.getUnmergedSolos, { tournamentId })).toEqual({ playerIds: [], message: null });
    const t2 = newTest();
    const standard = await setup(t2, { format: "standard", entries: [{ name: "Ravi" }] });
    expect(await asAdmin(t2).query(api.auctions.getUnmergedSolos, { tournamentId: standard.tournamentId })).toEqual({ playerIds: [], message: null });
  });

  test("staff only", async () => {
    const t = newTest();
    const { tournamentId } = await setup(t, { entries: [solo("Ravi")] });
    await expect(t.withIdentity(VIEWER_IDENTITY).query(api.auctions.getUnmergedSolos, { tournamentId })).rejects.toThrow();
  });
});
