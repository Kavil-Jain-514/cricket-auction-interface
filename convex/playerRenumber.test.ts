/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { coupleEntryKind, coupleRank, orderForCouplePdf } from "./coupleEntries";

// Fixtures follow auctions.test.ts (see there for why _generated stays in the glob).
const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const ADMIN_IDENTITY = { email: "admin@test.com", subject: "admin|1" };

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

const partner = (extra: Partial<NonNullable<Doc<"players">["partner"]>> = {}) => ({
  phoneNumber: "9123456780",
  role: ["Bowler"],
  battingBowlingHand: "Right-handed" as const,
  ranking: 8,
  ...extra,
});

/**
 * A couple tournament, entries out of PDF order: merged couple #1, solo #2,
 * registered couple #3, registered couple #4 (created before #3), solo #5.
 */
async function setup(t: T, opts: { format?: "standard" | "couple" } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminId = await ctx.db.insert("users", { email: ADMIN_IDENTITY.email, role: "admin", createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Couple Cup",
      createdBy: adminId,
      status: "setup",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 5, basePrice: 100_000, format: opts.format ?? "couple" },
      createdAt: now,
      updatedAt: now,
    });
    const player = (fields: Partial<Doc<"players">>) =>
      ctx.db.insert("players", {
        tournamentId,
        name: "Player",
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        auctionStatus: "pending",
        ranking: 8,
        createdAt: now,
        updatedAt: now,
        ...fields,
      });
    const coupleD = await player({ name: "D & Wife", playerNumber: 4, partner: partner() });
    const merged = await player({ name: "Ravi & Arjun", playerNumber: 1, gender: "male", partner: partner({ name: "Arjun", gender: "male" }) });
    const soloB = await player({ name: "Meera", playerNumber: 2, gender: "female" });
    const coupleC = await player({ name: "C & Wife", playerNumber: 3, partner: partner() });
    const soloE = await player({ name: "Esha", playerNumber: 5, gender: "female" });
    return { tournamentId, coupleC, coupleD, merged, soloB, soloE };
  });
}

const numbers = (t: T, ids: Id<"players">[]) =>
  t.run(async (ctx) => Promise.all(ids.map(async (id) => (await ctx.db.get(id))?.playerNumber)));

describe("couple entries", () => {
  test("a couple's rank is the two members' ranks added up, half points included", () => {
    expect(coupleRank({ ranking: 8, partner: { ranking: 8.5 } })).toBe(16.5);
    const mergedEntry = { ranking: 7, partner: { name: "Arjun", ranking: 10 } };
    expect(coupleRank(mergedEntry)).toBe(17);
    // A solo entry's rank is its own; a couple missing a member's rank has none.
    expect(coupleRank({ ranking: 9.5 })).toBe(9.5);
    expect(coupleRank({ ranking: 8, partner: {} })).toBeUndefined();
    expect(coupleRank({})).toBeUndefined();
  });

  test("PDF order: registered couples, then merged couples, then solos, each by player number", () => {
    const entries = [
      { _id: "m", playerNumber: 1, partner: { name: "Arjun" } },
      { _id: "s", playerNumber: 2 },
      { _id: "c3", playerNumber: 3, partner: {} },
      { _id: "c-none", partner: {} },
      { _id: "c1", playerNumber: 9, partner: {} },
    ];
    expect(entries.map(coupleEntryKind)).toEqual(["merged", "solo", "couple", "couple", "couple"]);
    expect(orderForCouplePdf(entries).map((e) => e._id)).toEqual(["c3", "c1", "c-none", "m", "s"]);
  });
});

describe("players:renumberInPdfOrder", () => {
  test("numbers every entry 1..N in the PDF's order and logs it", async () => {
    const t = newTest();
    const fx = await setup(t);
    const res = await t.withIdentity(ADMIN_IDENTITY).mutation(api.players.renumberInPdfOrder, { tournamentId: fx.tournamentId });
    expect(res).toEqual({ success: true, changed: 4 }); // the last solo is already #5
    expect(await numbers(t, [fx.coupleC, fx.coupleD, fx.merged, fx.soloB, fx.soloE])).toEqual([1, 2, 3, 4, 5]);

    const log = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(log.map((l) => l.action)).toContain("renumber_players");

    // Already in order: nothing changes.
    const again = await t.withIdentity(ADMIN_IDENTITY).mutation(api.players.renumberInPdfOrder, { tournamentId: fx.tournamentId });
    expect(again).toEqual({ success: true, changed: 0 });
  });

  test("refuses once any player has been in the auction, changing nothing", async () => {
    const t = newTest();
    const fx = await setup(t);
    await t.run((ctx) => ctx.db.patch(fx.soloE, { auctionStatus: "unsold" }));
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.players.renumberInPdfOrder, { tournamentId: fx.tournamentId }),
    ).rejects.toThrow(/before the auction starts/);
    expect(await numbers(t, [fx.coupleC, fx.coupleD, fx.merged, fx.soloB, fx.soloE])).toEqual([3, 4, 1, 2, 5]);
  });

  test("is for couple tournaments only", async () => {
    const t = newTest();
    const fx = await setup(t, { format: "standard" });
    await expect(
      t.withIdentity(ADMIN_IDENTITY).mutation(api.players.renumberInPdfOrder, { tournamentId: fx.tournamentId }),
    ).rejects.toThrow(/couple tournaments/);
  });

  test("needs access to the tournament", async () => {
    const t = newTest();
    const fx = await setup(t);
    await t.run((ctx) => ctx.db.insert("users", { email: "stranger@test.com", createdAt: Date.now() }));
    await expect(
      t.withIdentity({ email: "stranger@test.com", subject: "stranger|1" }).mutation(api.players.renumberInPdfOrder, { tournamentId: fx.tournamentId }),
    ).rejects.toThrow(/access to this tournament/);
  });
});
