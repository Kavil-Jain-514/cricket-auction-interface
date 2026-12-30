/// <reference types="vite/client" />
// The auction-day WhatsApp: 3 hours before the auction time the owner set,
// every player still in the pool (pending or unsold) with a phone number who
// didn't decline WhatsApp gets one "the auction is today" message, through
// the same outbox as the other messages. Owners can switch it off.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc } from "./_generated/dataModel";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const OWNER = { email: "owner@test.com", subject: "owner|1" };
const REGISTRAR = { email: "reg@test.com", subject: "reg|1" };
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 10, 4, 30); // 10:00 AM in India
const AT = Date.UTC(2027, 0, 10, 13, 30); // 7:00 PM in India, the same day
const SOURCE = "API Broadcast : 2fae60e8-a7f7-4a8d-a2dd-6a52f80f19b3";

type T = ReturnType<typeof convexTest>;

async function setup(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const owner = await ctx.db.insert("users", { email: OWNER.email, createdAt: now });
    const registrar = await ctx.db.insert("users", { email: REGISTRAR.email, createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Msg Cup",
      slug: "msg-cup",
      createdBy: owner,
      status: "setup",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 5 },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: owner, role: "owner", createdAt: now });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: registrar, role: "registrar", createdAt: now });
    const player = (name: string, over: Partial<Doc<"players">> = {}) =>
      ctx.db.insert("players", {
        tournamentId,
        name,
        age: 25,
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        auctionStatus: "pending",
        phoneNumber: "9876543210",
        consentWhatsApp: true,
        createdAt: now,
        updatedAt: now,
        ...over,
      });
    const ravi = await player("Ravi");
    const added = await player("Added By Organiser", { consentWhatsApp: undefined, phoneNumber: "9876500001" });
    const unsold = await player("Second Round", { auctionStatus: "unsold", phoneNumber: "9876500002" });
    await player("Declined", { consentWhatsApp: false });
    await player("No Phone", { phoneNumber: undefined });
    await player("Already Sold", { auctionStatus: "sold", soldPrice: 100_000 });
    await player("Removed", { auctionStatus: "final_unsold" });
    return { tournamentId, ravi, added, unsold };
  });
}

const outbox = (t: T) => t.run((ctx) => ctx.db.query("notifications").collect());
const reminderJobs = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (j) => j.name.includes("sendAuctionReminders") && j.state.kind === "pending",
    ),
  );
const accepted = (id: string) => Response.json({ success: "true", submitted_message_id: id });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  process.env.VARTALAAP_API_KEY = "test-key";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ["VARTALAAP_API_KEY", "VARTALAAP_SOURCE_REMINDER", "WHATSAPP_TEMPLATE_REMINDER"]) delete process.env[key];
});

describe("auction-day reminder", () => {
  test("setting the auction time schedules it 3 hours before the start", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    await t.withIdentity(OWNER).mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT });
    const jobs = await reminderJobs(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].scheduledTime).toBe(AT - 3 * HOUR);
    expect(jobs[0].args[0]).toEqual({ tournamentId: fx.tournamentId, auctionAt: AT });
  });

  test("sends to every pool player who can get WhatsApp, with the time and the live link", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    const fetchMock = vi.fn(async () => accepted("v.r"));
    vi.stubGlobal("fetch", fetchMock);
    await t.withIdentity(OWNER).mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const rows = (await outbox(t)).filter((r) => r.kind === "auction_reminder");
    expect(rows.map((r) => r.playerId).sort()).toEqual([fx.ravi, fx.added, fx.unsold].sort());
    expect(rows.every((r) => r.status === "sent")).toBe(true);

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies.find((b) => b.templateParams[1] === "Ravi")).toMatchObject({
      campaignName: "auction_reminder",
      destination: "+919876543210",
      templateParams: ["Msg Cup", "Ravi", "7:00 PM IST", "https://bid11pro.kaviljain.com/auction/msg-cup"],
      source: SOURCE,
    });
  });

  test("a changed time sends only for the new time; a repeat run sends nothing twice", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => accepted("v.r")));
    const asOwner = t.withIdentity(OWNER);
    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT });
    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT + HOUR });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.mutation(internal.notifications.sendAuctionReminders, { tournamentId: fx.tournamentId, auctionAt: AT + HOUR });

    const rows = (await outbox(t)).filter((r) => r.kind === "auction_reminder");
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.payload.playerName && "auctionAt" in r.payload && r.payload.auctionAt === AT + HOUR)).toBe(true);
  });

  test("switched off: nothing is sent; switched back on: it is scheduled again", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    const fetchMock = vi.fn(async () => accepted("v.r"));
    vi.stubGlobal("fetch", fetchMock);
    const asOwner = t.withIdentity(OWNER);
    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT });
    await asOwner.mutation(api.tournaments.setAuctionReminder, { tournamentId: fx.tournamentId, enabled: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await outbox(t)).filter((r) => r.kind === "auction_reminder")).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(fx.tournamentId)))?.auctionReminderOff).toBe(true);

    vi.setSystemTime(NOW);
    await asOwner.mutation(api.tournaments.setAuctionReminder, { tournamentId: fx.tournamentId, enabled: true });
    expect(await reminderJobs(t)).toHaveLength(1);
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(logs.filter((l) => l.action === "set_auction_reminder").map((l) => l.newData)).toEqual([{ enabled: false }, { enabled: true }]);
  });

  test("a time already within 3 hours sends now; a time in the past or a cleared time sends nothing", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => accepted("v.r")));
    const asOwner = t.withIdentity(OWNER);
    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: NOW - HOUR });
    expect(await reminderJobs(t)).toEqual([]);
    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: null });
    expect(await reminderJobs(t)).toEqual([]);

    await asOwner.mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: NOW + HOUR });
    const jobs = await reminderJobs(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].scheduledTime).toBeLessThan(NOW + 1000);
  });

  test("a completed tournament sends nothing", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    await t.withIdentity(OWNER).mutation(api.tournaments.setAuctionTime, { tournamentId: fx.tournamentId, auctionAt: AT });
    await t.run((ctx) => ctx.db.patch(fx.tournamentId, { status: "completed" }));
    await t.mutation(internal.notifications.sendAuctionReminders, { tournamentId: fx.tournamentId, auctionAt: AT });
    expect((await outbox(t)).filter((r) => r.kind === "auction_reminder")).toEqual([]);
  });

  test("VARTALAAP_SOURCE_REMINDER and WHATSAPP_TEMPLATE_REMINDER override the campaign", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    process.env.VARTALAAP_SOURCE_REMINDER = "API Broadcast : other";
    process.env.WHATSAPP_TEMPLATE_REMINDER = "auction_reminder_v3";
    await t.run((ctx) => ctx.db.patch(fx.tournamentId, { auctionAt: AT }));
    const fetchMock = vi.fn(async () => accepted("v.r"));
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(internal.notifications.sendAuctionReminders, { tournamentId: fx.tournamentId, auctionAt: AT });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ campaignName: "auction_reminder_v3", source: "API Broadcast : other" });
  });

  test("only owners switch it", async () => {
    const t = convexTest(schema, modules);
    const fx = await setup(t);
    await expect(
      t.withIdentity(REGISTRAR).mutation(api.tournaments.setAuctionReminder, { tournamentId: fx.tournamentId, enabled: false }),
    ).rejects.toThrow(/access to this tournament/);
  });
});

