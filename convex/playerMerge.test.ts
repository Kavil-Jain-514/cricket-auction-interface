/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { isMergedCouple } from "./coupleEntries";

// Discover the Convex function modules for the test runtime (see
// auctions.test.ts for why _generated must stay included).
const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const ADMIN_IDENTITY = { email: "admin@test.com", subject: "admin|1" };
const VIEWER_IDENTITY = { email: "viewer@test.com", subject: "viewer|1" };

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

/** A couple tournament with two solo players (male #1, female #2) and a team. */
async function setup(t: T, opts: { format?: "standard" | "couple" } = {}) {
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
        bidTimerSeconds: 30,
        maxPlayersPerTeam: 5,
        basePrice: 100_000,
        categories: [{ id: "gold", name: "Gold", basePrice: 200_000, order: 1, colour: "#ffcc00" }],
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
    const player = (fields: Partial<Doc<"players">>) =>
      ctx.db.insert("players", {
        tournamentId,
        name: "Player",
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        auctionStatus: "pending",
        createdAt: now,
        updatedAt: now,
        ...fields,
      });
    const male = await player({
      name: "Ravi",
      phoneNumber: "9876543210",
      age: 30,
      photoUrl: "https://res.cloudinary.com/demo/ravi.jpg",
      role: ["Batter"],
      gender: "male",
      ranking: 8,
      categoryId: "gold",
      playerNumber: 1,
      tshirtSize: "L",
      jerseyNumber: 7,
      jerseyName: "RAVI",
    });
    const female = await player({
      name: "Priya",
      phoneNumber: "9123456780",
      age: 28,
      photoUrl: "https://res.cloudinary.com/demo/priya.jpg",
      role: ["Bowler"],
      battingBowlingHand: "Left-handed",
      gender: "female",
      ranking: 9,
      basePrice: 150_000,
      playerNumber: 2,
      tshirtSize: "S",
      jerseyNumber: 11,
      jerseyName: "PRIYA",
      consentWhatsApp: true,
    });
    const registrationId = await ctx.db.insert("registrations", {
      tournamentId,
      name: "Priya",
      role: ["Bowler"],
      battingBowlingHand: "Left-handed",
      phoneNumber: "9123456780",
      consentWhatsApp: true,
      status: "approved",
      fee: 0,
      gender: "female",
      ranking: 9,
      playerId: female,
      createdAt: now,
    });
    return { tournamentId, teamId, male, female, registrationId };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN_IDENTITY);
const get = <Tb extends "players" | "tournaments" | "registrations">(t: T, id: Id<Tb>) => t.run((ctx) => ctx.db.get(id));
const playersOf = (t: T, tournamentId: Id<"tournaments">) =>
  t.run((ctx) => ctx.db.query("players").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).collect());

describe("players.mergeCouple", () => {
  test("two solo players become one couple: the first keeps its row and gains the second as partner", async () => {
    const t = newTest();
    const { tournamentId, male, female, registrationId } = await setup(t);

    const result = await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    expect(result).toMatchObject({ success: true, coupleId: male });

    const couple = await get(t, male);
    expect(couple).toMatchObject({
      name: "Ravi & Priya",
      photoUrl: "https://res.cloudinary.com/demo/ravi.jpg",
      role: ["Batter"],
      ranking: 8,
      categoryId: "gold",
      playerNumber: 1,
      auctionStatus: "pending",
      partner: {
        name: "Priya",
        photoUrl: "https://res.cloudinary.com/demo/priya.jpg",
        phoneNumber: "9123456780",
        age: 28,
        role: ["Bowler"],
        battingBowlingHand: "Left-handed",
        tshirtSize: "S",
        jerseyNumber: 11,
        ranking: 9,
        gender: "female",
      },
    });
    // A merged couple records both members' genders.
    expect(couple?.gender).toBe("male");
    expect(couple?.mergedFrom).toMatchObject({ name: "Ravi", partnerPlayer: { playerId: female, name: "Priya" } });

    // The female row is gone; one auction entry is left.
    expect(await get(t, female)).toBeNull();
    expect((await playersOf(t, tournamentId)).length).toBe(1);
    expect((await get(t, tournamentId))?.auctionCounts).toMatchObject({ pending: 1 });
    // Her registration now points at the couple.
    expect((await get(t, registrationId))?.playerId).toBe(male);

    const log = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(log.map((l) => l.action)).toContain("merge_couple");
  });

  test("any two solo players can be merged, whatever their genders", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    const solo = (name: string, gender: "male" | "female", phoneNumber: string) =>
      t.run((ctx) =>
        ctx.db.insert("players", {
          tournamentId, name, role: ["Batter"], battingBowlingHand: "Right-handed", phoneNumber,
          gender, ranking: 7, auctionStatus: "pending", createdAt: 0, updatedAt: 0,
        }),
      );
    const arjun = await solo("Arjun", "male", "9000000001");
    const meera = await solo("Meera", "female", "9000000002");

    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: arjun });
    expect(await get(t, male)).toMatchObject({ name: "Ravi & Arjun", gender: "male", partner: { name: "Arjun", gender: "male" } });

    // The first picked keeps its row, number and category.
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: meera, partnerPlayerId: female });
    expect(await get(t, meera)).toMatchObject({ name: "Meera & Priya", gender: "female", partner: { name: "Priya", gender: "female" } });
    expect(await get(t, female)).toBeNull();
  });

  test("players without a gender can be merged: the couple then records no genders", async () => {
    const t = newTest();
    const { male, female } = await setup(t);
    await t.run((ctx) => ctx.db.patch(female, { gender: undefined }));
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    const couple = await get(t, male);
    expect(couple?.gender).toBeUndefined();
    expect(couple?.partner?.gender).toBeUndefined();
    expect(couple?.partner?.name).toBe("Priya");

    // Split gives each player back the gender they had.
    const { partnerId } = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    expect((await get(t, male))?.gender).toBe("male");
    expect((await get(t, partnerId))?.gender).toBeUndefined();

    // Only one side known: the couple records none, and split gives it back.
    await t.run((ctx) => ctx.db.patch(partnerId, { gender: "female" }));
    await t.run((ctx) => ctx.db.patch(male, { gender: undefined }));
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: partnerId });
    expect((await get(t, male))?.partner?.gender).toBeUndefined();
    const split = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    expect((await get(t, split.partnerId))?.gender).toBe("female");
    expect((await get(t, male))?.gender).toBeUndefined();
  });

  test("refuses anything but two pending solo players of a couple tournament", async () => {
    const t = newTest();
    const { tournamentId, teamId, male, female } = await setup(t);
    const merge = (a: Id<"players">, b: Id<"players">) => asAdmin(t).mutation(api.players.mergeCouple, { playerId: a, partnerPlayerId: b });

    await expect(merge(male, male)).rejects.toThrow(/two different players/);


    // Not pending.
    await t.run((ctx) => ctx.db.patch(female, { auctionStatus: "unsold" }));
    await expect(merge(male, female)).rejects.toThrow(/haven't been in the auction/);
    await t.run((ctx) => ctx.db.patch(female, { auctionStatus: "pending" }));

    // A captain.
    await t.run((ctx) => ctx.db.patch(teamId, { captainPlayerId: female }));
    await expect(merge(male, female)).rejects.toThrow(/captain/);
    await t.run((ctx) => ctx.db.patch(teamId, { captainPlayerId: undefined }));

    // The merged entry must be a valid couple (the partner needs a phone).
    await t.run((ctx) => ctx.db.patch(female, { phoneNumber: undefined }));
    await expect(merge(male, female)).rejects.toThrow(/Priya: Phone number is required/);
    await t.run((ctx) => ctx.db.patch(male, { ranking: undefined }));
    await expect(merge(male, female)).rejects.toThrow(/Ravi: Ranking is required/);
    await t.run((ctx) => ctx.db.patch(male, { ranking: 8 }));
    await t.run((ctx) => ctx.db.patch(female, { phoneNumber: "9123456780" }));
    // A couple needs two contact numbers: say which two players share one and how to fix it.
    await t.run((ctx) => ctx.db.patch(female, { phoneNumber: "9876543210" }));
    await expect(merge(male, female)).rejects.toThrow(
      "Can't merge: Ravi and Priya have the same phone number. A couple needs two different numbers: edit one of them in Manage Players, then merge.",
    );
    await t.run((ctx) => ctx.db.patch(female, { phoneNumber: "9123456780" }));

    // Already a couple.
    await merge(male, female);
    const solo = await t.run((ctx) =>
      ctx.db.insert("players", {
        tournamentId, name: "Meera", role: ["Batter"], battingBowlingHand: "Right-handed", phoneNumber: "9000000002",
        gender: "female", ranking: 7, auctionStatus: "pending", createdAt: 0, updatedAt: 0,
      }),
    );
    await expect(merge(male, solo)).rejects.toThrow(/already a couple/);

    // Another tournament's player.
    const other = await setup(t);
    await expect(merge(solo, other.male)).rejects.toThrow(/same tournament/);
  });

  test("standard tournaments have no couples", async () => {
    const t = newTest();
    const { male, female } = await setup(t, { format: "standard" });
    await expect(asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female })).rejects.toThrow(
      /couple tournaments/,
    );
  });

  test("only the tournament's owner may merge", async () => {
    const t = newTest();
    const { male, female } = await setup(t);
    await expect(
      t.withIdentity(VIEWER_IDENTITY).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female }),
    ).rejects.toThrow();
    expect(await get(t, female)).not.toBeNull();
  });

  test("viewers never see the saved solo entry (it holds a phone number)", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });

    const publicList = await t.withIdentity(VIEWER_IDENTITY).query(api.players.listByTournament, { tournamentId });
    expect(publicList).toHaveLength(1);
    expect(publicList[0]).not.toHaveProperty("mergedFrom");
    expect(publicList[0].partner).toMatchObject({ name: "Priya" });
    expect(JSON.stringify(publicList)).not.toContain("9123456780");

    const staffList = await asAdmin(t).query(api.players.listByTournament, { tournamentId });
    expect(staffList[0]).toHaveProperty("mergedFrom");
  });
});

describe("players.splitCouple", () => {
  test("undoes a merge: both solo players come back as they were", async () => {
    const t = newTest();
    const { tournamentId, male, female, registrationId } = await setup(t);
    const before = { male: await get(t, male), female: await get(t, female) };
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });

    const result = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    expect(result.success).toBe(true);

    const strip = (p: Doc<"players"> | null) => {
      const { _id, _creationTime, updatedAt, ...rest } = p!;
      return rest;
    };
    expect(strip(await get(t, male))).toEqual(strip(before.male));
    const restored = await get(t, result.partnerId);
    // A new row, so it remembers its first id (snapshots find the player by it).
    expect(strip(restored)).toEqual({ ...strip(before.female), originalId: female });

    expect((await get(t, registrationId))?.playerId).toBe(result.partnerId);
    expect((await playersOf(t, tournamentId)).length).toBe(2);
    expect((await get(t, tournamentId))?.auctionCounts).toMatchObject({ pending: 2 });
    const log = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(log.map((l) => l.action)).toContain("split_couple");
  });

  test("the female gets a new player number when hers was taken meanwhile", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    // #2 is free again, so the next player added gets it.
    await asAdmin(t).mutation(api.players.create, {
      tournamentId, name: "Kiran", age: 25, role: ["Batter"], battingBowlingHand: "Right-handed",
      phoneNumber: "9000000003", gender: "male", ranking: 7,
    });

    const { partnerId } = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    const numbers = (await playersOf(t, tournamentId)).map((p) => p.playerNumber).sort();
    expect(numbers).toEqual([1, 2, 3]);
    expect((await get(t, partnerId))?.playerNumber).toBe(3);
  });

  test("a partner field cleared while merged stays cleared after the split (P3-10)", async () => {
    const t = newTest();
    const { male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await asAdmin(t).mutation(api.players.update, {
      id: male,
      partner: { phoneNumber: "9123456780", role: ["Bowler"], battingBowlingHand: "Left-handed", ranking: 9 },
    });
    const { partnerId } = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    const priya = await get(t, partnerId);
    expect(priya).toMatchObject({ name: "Priya", phoneNumber: "9123456780", ranking: 9 });
    expect(priya?.age).toBeUndefined();
    expect(priya?.tshirtSize).toBeUndefined();
    expect(priya?.jerseyNumber).toBeUndefined();
    // Fields the couple doesn't carry come back from before the merge.
    expect(priya).toMatchObject({ jerseyName: "PRIYA", consentWhatsApp: true });
  });

  test("a full plan: split says a free player slot is needed (P3-16)", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await t.run((ctx) => ctx.db.patch(tournamentId, { plan: { tier: "free", maxTeams: 4, maxPlayers: 1 } }));
    await expect(asAdmin(t).mutation(api.players.splitCouple, { playerId: male })).rejects.toThrow(
      /Splitting needs a free player slot.*allows 1 player.*Remove a player or upgrade/,
    );
  });

  test("refuses a couple that wasn't merged or has been in the auction", async () => {
    const t = newTest();
    const { tournamentId, teamId, male, female } = await setup(t);
    await expect(asAdmin(t).mutation(api.players.splitCouple, { playerId: male })).rejects.toThrow(/wasn't made by merging/);

    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await t.run((ctx) => ctx.db.patch(male, { auctionStatus: "sold", teamId, soldPrice: 200_000 }));
    await expect(asAdmin(t).mutation(api.players.splitCouple, { playerId: male })).rejects.toThrow(/been in the auction/);
    expect((await playersOf(t, tournamentId)).length).toBe(1);
  });

  test("a merged couple can't be edited to a solo: that would lose the second player", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await expect(
      asAdmin(t).mutation(api.players.update, { id: male, name: "Ravi", partner: null, gender: "male" }),
    ).rejects.toThrow(/Split/);
    expect(await get(t, male)).toMatchObject({ name: "Ravi & Priya", partner: { name: "Priya" } });

    await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    expect((await playersOf(t, tournamentId)).map((p) => p.name).sort()).toEqual(["Priya", "Ravi"]);
  });

  test("a couple that registered together can still be edited to a solo", async () => {
    const t = newTest();
    const { male } = await setup(t);
    await t.run((ctx) =>
      ctx.db.patch(male, {
        gender: undefined,
        partner: { phoneNumber: "9123456780", role: ["Bowler"], battingBowlingHand: "Left-handed", ranking: 9 },
      }),
    );
    await asAdmin(t).mutation(api.players.update, { id: male, partner: null, gender: "male" });
    const solo = await get(t, male);
    expect(solo?.partner).toBeUndefined();
    expect(solo?.gender).toBe("male");
  });

  test("solos merge with whatever playing styles they have, and editing and splitting keep them", async () => {
    const t = newTest();
    const { male, female, tournamentId } = await setup(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(male, { role: ["Batter", "Bowler"] });
      await ctx.db.patch(female, { role: ["Batter", "Wicket Keeper"] });
    });
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    expect(await get(t, male)).toMatchObject({ role: ["Batter", "Bowler"], partner: { role: ["Batter", "Wicket Keeper"] } });

    await asAdmin(t).mutation(api.players.update, {
      id: male,
      ranking: 9,
      partner: { phoneNumber: "9123456780", role: ["Batter", "Wicket Keeper"], battingBowlingHand: "Left-handed", ranking: 9 },
    });
    await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });
    const players = await playersOf(t, tournamentId);
    expect(players.find((p) => p.name === "Ravi")?.role).toEqual(["Batter", "Bowler"]);
    expect(players.find((p) => p.name === "Priya")?.role).toEqual(["Batter", "Wicket Keeper"]);
  });

  test("a couple that registered together still picks one type each", async () => {
    const t = newTest();
    const { male } = await setup(t);
    await expect(
      asAdmin(t).mutation(api.players.update, {
        id: male,
        gender: null,
        partner: { phoneNumber: "9123456780", role: ["Wicket Keeper"], battingBowlingHand: "Left-handed", ranking: 9 },
      }),
    ).rejects.toThrow(/Choose one type/);
  });

  test("editing a merged couple keeps the partner's name, photo and both genders", async () => {
    const t = newTest();
    const { male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await asAdmin(t).mutation(api.players.update, {
      id: male,
      partner: { phoneNumber: "9123456780", role: ["All-Rounder"], battingBowlingHand: "Left-handed", ranking: 10 },
    });
    expect(await get(t, male)).toMatchObject({ gender: "male" });
    expect((await get(t, male))?.partner).toMatchObject({
      gender: "female",
      name: "Priya",
      photoUrl: "https://res.cloudinary.com/demo/priya.jpg",
      role: ["All-Rounder"],
      ranking: 10,
    });
  });
});

describe("partner photo on the owner's forms", () => {
  test("a new partner photo is checked like any player photo; the stored one isn't re-checked", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    const partner = { phoneNumber: "9123456780", role: ["Bowler"], battingBowlingHand: "Left-handed" as const, ranking: 9 };
    await expect(
      asAdmin(t).mutation(api.players.create, {
        tournamentId, name: "Sam & Tia", age: 30, role: ["Batter"], battingBowlingHand: "Right-handed",
        phoneNumber: "9000000005", ranking: 8, partner: { ...partner, phoneNumber: "9000000006", photoUrl: "https://evil.example/x.png" },
      }),
    ).rejects.toThrow(/photo/i);

    // A legacy photo saved by a merge stays editable.
    await t.run((ctx) => ctx.db.patch(female, { photoUrl: "https://old-host.example/priya.png" }));
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await asAdmin(t).mutation(api.players.update, { id: male, partner: { ...partner, ranking: 10 } });
    await expect(
      asAdmin(t).mutation(api.players.update, { id: male, partner: { ...partner, photoUrl: "https://evil.example/x.png" } }),
    ).rejects.toThrow(/photo/i);
    expect((await get(t, male))?.partner).toMatchObject({ photoUrl: "https://old-host.example/priya.png", ranking: 10 });
  });
});

describe("registrations.unapprove and merged couples", () => {
  test("refused while the player is merged into a couple", async () => {
    const t = newTest();
    const { male, female, registrationId } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    await expect(asAdmin(t).mutation(api.registrations.unapprove, { registrationId })).rejects.toThrow(/Split the couple first/);
    expect(await get(t, male)).not.toBeNull();
  });
});

describe("players.deletePlayer and merged couples (AUDIT 2026-12 F-02)", () => {
  test("refused: deleting the couple would silently delete the second player too", async () => {
    const t = newTest();
    const { male, female, registrationId } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });

    await expect(asAdmin(t).mutation(api.players.deletePlayer, { id: male })).rejects.toThrow(/Split the couple first/);

    expect(await get(t, male)).toMatchObject({ name: "Ravi & Priya", mergedFrom: { partnerPlayer: { name: "Priya" } } });
    expect(await get(t, registrationId)).toMatchObject({ status: "approved", playerId: male });
  });

  test("after a split, each player can be deleted on their own", async () => {
    const t = newTest();
    const { male, female } = await setup(t);
    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    const { partnerId } = await asAdmin(t).mutation(api.players.splitCouple, { playerId: male });

    await asAdmin(t).mutation(api.players.deletePlayer, { id: male });
    expect(await get(t, male)).toBeNull();
    expect(await get(t, partnerId)).toMatchObject({ name: "Priya" });
  });
});

describe("one marker for a merged couple (AUDIT 2026-12 F-05)", () => {
  const registeredCouple = {
    name: "Amit & Neha",
    age: 30,
    role: ["Batter"],
    battingBowlingHand: "Right-handed" as const,
    phoneNumber: "9811111111",
    ranking: 8,
    partner: { phoneNumber: "9822222222", role: ["Bowler"], battingBowlingHand: "Right-handed" as const, ranking: 9 },
  };

  test("isMergedCouple: a partner with a name (set only by merging) is a merged couple", () => {
    expect(isMergedCouple({})).toBe(false);
    expect(isMergedCouple({ partner: {} })).toBe(false);
    expect(isMergedCouple({ partner: { name: "Priya" } })).toBe(true);
  });

  test("players.create refuses a partner name: only merging sets it", async () => {
    const t = newTest();
    const { tournamentId } = await setup(t);
    await expect(
      asAdmin(t).mutation(api.players.create, { tournamentId, ...registeredCouple, partner: { ...registeredCouple.partner, name: "Neha" } }),
    ).rejects.toThrow(/set only by merging two players/);
    // The same couple without it is fine, and so is a hand-entered pair with both genders.
    await asAdmin(t).mutation(api.players.create, { tournamentId, ...registeredCouple });
    const pair = await asAdmin(t).mutation(api.players.create, {
      tournamentId, ...registeredCouple, name: "Sam & Raj", phoneNumber: "9833333333", gender: "male",
      partner: { ...registeredCouple.partner, phoneNumber: "9844444444", gender: "male" },
    });
    expect(isMergedCouple((await get(t, pair))!)).toBe(false);
  });

  test("players.update refuses a partner name on a couple that wasn't merged, and keeps it on one that was", async () => {
    const t = newTest();
    const { tournamentId, male, female } = await setup(t);
    const couple = await asAdmin(t).mutation(api.players.create, { tournamentId, ...registeredCouple });
    await expect(
      asAdmin(t).mutation(api.players.update, { id: couple, partner: { ...registeredCouple.partner, name: "Neha" } }),
    ).rejects.toThrow(/set only by merging two players/);
    expect((await get(t, couple))?.partner?.name).toBeUndefined();

    await asAdmin(t).mutation(api.players.mergeCouple, { playerId: male, partnerPlayerId: female });
    const merged = (await get(t, male))!;
    await asAdmin(t).mutation(api.players.update, { id: male, partner: { ...merged.partner!, ranking: 10 } });
    expect((await get(t, male))?.partner).toMatchObject({ name: "Priya", ranking: 10 });
  });
});
