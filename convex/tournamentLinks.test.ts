/// <reference types="vite/client" />
// Readable tournament links: /register/<name>, /results/<name>,
// /auction/<name>, /tournament/<name>. Fixtures follow plans.test.ts.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { slugify, validateLinkName } from "./tournamentLinks";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const SUPER = { email: "super@test.com", subject: "super|1" };
const ORG = { email: "org@test.com", subject: "org|1" };
const ORG_B = { email: "orgb@test.com", subject: "orgb|1" };

const SETTINGS = { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 5 };

type T = ReturnType<typeof convexTest>;

async function users(t: T) {
  await t.run(async (ctx) => {
    await ctx.db.insert("users", { email: SUPER.email, role: "admin", createdAt: Date.now() });
    await ctx.db.insert("users", { email: ORG.email, accountType: "organiser", accountTypeChosenAt: 1, createdAt: Date.now() });
    await ctx.db.insert("users", { email: ORG_B.email, accountType: "organiser", accountTypeChosenAt: 1, createdAt: Date.now() });
  });
}

const create = (t: T, name: string, who = ORG) => t.withIdentity(who).mutation(api.tournaments.create, { name, settings: SETTINGS });
const get = (t: T, id: Id<"tournaments">) => t.run((ctx) => ctx.db.get(id));
const resolve = (t: T, ref: string) => t.query(api.tournamentLinks.resolve, { ref });

describe("slugify", () => {
  test.each([
    ["Indian Premier League 2027", "indian-premier-league-2027"],
    ["  Café   Cup!! ", "cafe-cup"],
    ["Mumbai's T20 — Season #3", "mumbais-t20-season-3"],
    ["A", "a-tournament"],
    ["!!!", "tournament"],
  ])("%s → %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  test("long names are cut to 60 characters without a trailing hyphen", () => {
    const slug = slugify("Very ".repeat(30) + "Long Cup");
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug).not.toMatch(/-$/);
  });
});

describe("validateLinkName", () => {
  test.each([
    ["ipl-2027", null],
    ["IPL-2027", "Use lowercase letters, numbers and hyphens only"],
    ["ab", "Use 3 to 60 characters"],
    ["a".repeat(61), "Use 3 to 60 characters"],
    ["-ipl", "Use lowercase letters, numbers and hyphens only"],
    ["ipl--2027", "Use lowercase letters, numbers and hyphens only"],
    ["create", "That link name is reserved"],
    ["waiting", "That link name is reserved"],
  ])("%s", (slug, error) => {
    expect(validateLinkName(slug)).toBe(error);
  });
});

describe("new tournaments get a link name", () => {
  test("from the tournament name; a name already taken gets -2, then -3", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const first = await create(t, "Indian Premier League 2027");
    const second = await create(t, "Indian Premier League 2027", ORG_B);
    const third = await create(t, "indian premier league 2027!");
    expect((await get(t, first))?.slug).toBe("indian-premier-league-2027");
    expect((await get(t, second))?.slug).toBe("indian-premier-league-2027-2");
    expect((await get(t, third))?.slug).toBe("indian-premier-league-2027-3");
  });

  test("renaming the tournament keeps its link", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    await t.withIdentity(ORG).mutation(api.tournaments.update, { id, name: "Winter Cup" });
    expect((await get(t, id))?.slug).toBe("summer-cup");
  });
});

describe("resolve", () => {
  test("finds a tournament by its link name in any case, by its id, and not by anything else", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    expect(await resolve(t, "summer-cup")).toEqual({ tournamentId: id, slug: "summer-cup" });
    expect(await resolve(t, "Summer-Cup")).toEqual({ tournamentId: id, slug: "summer-cup" });
    expect(await resolve(t, id)).toEqual({ tournamentId: id, slug: "summer-cup" });
    expect(await resolve(t, "winter-cup")).toBeNull();
    expect(await resolve(t, "x".repeat(500))).toBeNull();
  });

  test("a tournament from before link names resolves by id with no name", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").first())!._id;
      return await ctx.db.insert("tournaments", { name: "Old Cup", createdBy: owner, status: "draft", settings: SETTINGS, createdAt: 1, updatedAt: 1 });
    });
    expect(await resolve(t, id)).toEqual({ tournamentId: id, slug: null });
  });

  test("the auction link maps a link name or a room id to the room", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    expect(await t.query(api.tournamentLinks.resolveAuction, { ref: "summer-cup" })).toEqual({ tournamentId: id, slug: "summer-cup", roomId: null });
    const roomId = await t.run(async (ctx) => {
      const createdBy = (await ctx.db.query("users").first())!._id;
      return await ctx.db.insert("auctionRooms", { tournamentId: id, name: "Main", status: "waiting", createdBy, createdAt: 1, updatedAt: 1 });
    });
    const byName = await t.query(api.tournamentLinks.resolveAuction, { ref: "summer-cup" });
    expect(byName).toEqual({ tournamentId: id, slug: "summer-cup", roomId });
    expect(await t.query(api.tournamentLinks.resolveAuction, { ref: roomId })).toEqual(byName);
    expect(await t.query(api.tournamentLinks.resolveAuction, { ref: "nope-cup" })).toBeNull();
  });
});

describe("setLinkName", () => {
  test("the owner changes the link; every earlier link still finds the tournament", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    await t.withIdentity(ORG).mutation(api.tournamentLinks.setLinkName, { tournamentId: id, slug: "ipl-2027" });
    expect((await get(t, id))?.slug).toBe("ipl-2027");
    expect(await resolve(t, "summer-cup")).toEqual({ tournamentId: id, slug: "ipl-2027" });
    expect(await resolve(t, "ipl-2027")).toEqual({ tournamentId: id, slug: "ipl-2027" });

    // Going back to an earlier name is allowed: it is still this tournament's.
    await t.withIdentity(ORG).mutation(api.tournamentLinks.setLinkName, { tournamentId: id, slug: "summer-cup" });
    expect(await resolve(t, "ipl-2027")).toEqual({ tournamentId: id, slug: "summer-cup" });

    const audit = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audit.filter((a) => a.action === "set_link_name")).toHaveLength(2);
  });

  test("refuses a name another tournament uses or used, a bad format and a reserved name", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const mine = await create(t, "Summer Cup");
    const theirs = await create(t, "Winter Cup", ORG_B);
    await t.withIdentity(ORG_B).mutation(api.tournamentLinks.setLinkName, { tournamentId: theirs, slug: "winter-league" });
    const as = t.withIdentity(ORG);
    await expect(as.mutation(api.tournamentLinks.setLinkName, { tournamentId: mine, slug: "winter-league" })).rejects.toThrow(/already used/);
    await expect(as.mutation(api.tournamentLinks.setLinkName, { tournamentId: mine, slug: "winter-cup" })).rejects.toThrow(/already used/);
    await expect(as.mutation(api.tournamentLinks.setLinkName, { tournamentId: mine, slug: "Bad Name" })).rejects.toThrow(/lowercase/);
    await expect(as.mutation(api.tournamentLinks.setLinkName, { tournamentId: mine, slug: "create" })).rejects.toThrow(/reserved/);
    expect((await get(t, mine))?.slug).toBe("summer-cup");
  });

  test("accepts the name typed in capitals or with spaces by normalising it first", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    await t.withIdentity(ORG).mutation(api.tournamentLinks.setLinkName, { tournamentId: id, slug: "  IPL-2027 " });
    expect((await get(t, id))?.slug).toBe("ipl-2027");
  });

  test("refuses a name shaped like a tournament id", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    const other = await create(t, "Other Cup");
    await expect(t.withIdentity(ORG).mutation(api.tournamentLinks.setLinkName, { tournamentId: id, slug: other })).rejects.toThrow();
  });
});

describe("backfill and delete", () => {
  test("backfill names every tournament without one, oldest first, and is safe to run twice", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const [older, newer, named] = await t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").first())!._id;
      const insert = (name: string, createdAt: number) =>
        ctx.db.insert("tournaments", { name, createdBy: owner, status: "draft", settings: SETTINGS, createdAt, updatedAt: createdAt });
      return [await insert("Old Cup", 1), await insert("Old Cup", 2), await insert("Named Cup", 3)];
    });
    await t.mutation(internal.tournamentLinks.backfillLinkNames, {});
    await t.mutation(internal.tournamentLinks.backfillLinkNames, {});
    expect((await get(t, older))?.slug).toBe("old-cup");
    expect((await get(t, newer))?.slug).toBe("old-cup-2");
    expect((await get(t, named))?.slug).toBe("named-cup");
    const rows = await t.run((ctx) => ctx.db.query("tournamentSlugs").collect());
    expect(rows).toHaveLength(3);
  });

  test("deleting a tournament frees its link names", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    await t.withIdentity(ORG).mutation(api.tournaments.deleteTournament, { id, confirmName: "Summer Cup" });
    expect(await resolve(t, "summer-cup")).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("tournamentSlugs").collect())).toEqual([]);
    const again = await create(t, "Summer Cup");
    expect((await get(t, again))?.slug).toBe("summer-cup");
  });
});

describe("pages that build links", () => {
  test("public results carry the link name, for the canonical URL", async () => {
    const t = convexTest(schema, modules);
    await users(t);
    const id = await create(t, "Summer Cup");
    await t.run((ctx) => ctx.db.patch(id, { status: "completed" }));
    const results = await t.query(api.results.getPublicResults, { tournamentId: id });
    expect(results?.tournament.slug).toBe("summer-cup");
  });
});
