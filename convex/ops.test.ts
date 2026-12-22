/// <reference types="vite/client" />
// Live-ops panel (AUDIT 2026-10 Phase 5, D2): presence for consoles and owner
// paddles (not viewers), client error reports, webhook log, and one
// super-admin overview.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { webhookNeedsAttention } from "./ops";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const SUPER = { email: "super@test.com", subject: "super|1" };
const ORG = { email: "org@test.com", subject: "org|1" };
const OWNER = { email: "owner@test.com", subject: "owner|1" };
const STRANGER = { email: "stranger@test.com", subject: "x|1" };
const SECRET = "whsec_test";

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A signed order.paid for a registration fee order nobody recorded. */
async function postUnknownRegistrationPayment(t: ReturnType<typeof convexTest>, orderId: string) {
  const body = JSON.stringify({
    event: "order.paid",
    payload: {
      payment: { entity: { id: `pay_${orderId}`, amount: 20_000, order_id: orderId, status: "captured" } },
      order: { entity: { id: orderId, amount: 20_000, amount_paid: 20_000, status: "paid", notes: { registrationId: "reg_unknown" } } },
    },
  });
  return await t.fetch("/razorpay/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Razorpay-Signature": await hmacHex(SECRET, body) },
    body,
  });
}

async function setup(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("users", { email: SUPER.email, role: "admin", createdAt: now });
    const orgId = await ctx.db.insert("users", { email: ORG.email, createdAt: now });
    const ownerId = await ctx.db.insert("users", { email: OWNER.email, createdAt: now });
    await ctx.db.insert("users", { email: STRANGER.email, createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Ops Cup",
      createdBy: orgId,
      status: "active",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 3 },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: orgId, role: "owner", createdAt: now });
    const teamId = await ctx.db.insert("teams", {
      tournamentId,
      name: "A",
      ownerName: "o",
      purseRemaining: 1_000_000,
      purseSpent: 0,
      colorPrimary: "#111111",
      colorSecondary: "#222222",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("teamMembers", { teamId, tournamentId, userId: ownerId, role: "owner", createdAt: now });
    const roomId = await ctx.db.insert("auctionRooms", {
      tournamentId,
      name: "Room",
      status: "live",
      createdBy: orgId,
      createdAt: now,
      updatedAt: now,
    });
    return { tournamentId, roomId };
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
});

describe("presence (consoles and owner paddles only)", () => {
  test("heartbeats show who is connected, by role, and go stale after 75 s", async () => {
    const t = convexTest(schema, modules);
    const { roomId } = await setup(t);
    await t.withIdentity(ORG).mutation(api.ops.heartbeat, { auctionRoomId: roomId });
    await t.withIdentity(OWNER).mutation(api.ops.heartbeat, { auctionRoomId: roomId });
    await t.withIdentity(STRANGER).mutation(api.ops.heartbeat, { auctionRoomId: roomId });

    let [room] = (await t.withIdentity(SUPER).query(api.ops.liveOverview, {})).rooms;
    expect(room.online.map((p) => [p.email, p.role]).sort()).toEqual([
      [ORG.email, "console"],
      [OWNER.email, "owner"],
    ]);

    vi.advanceTimersByTime(80_000);
    [room] = (await t.withIdentity(SUPER).query(api.ops.liveOverview, {})).rooms;
    expect(room.online).toEqual([]);
  });
});

describe("client error reports", () => {
  test("staff and owners can report; strangers are ignored; messages are capped", async () => {
    const t = convexTest(schema, modules);
    const { roomId } = await setup(t);
    await t.withIdentity(ORG).mutation(api.ops.reportClientError, {
      auctionRoomId: roomId,
      fn: "auctions:placeBid",
      message: "x".repeat(1_000),
    });
    await t.withIdentity(STRANGER).mutation(api.ops.reportClientError, { auctionRoomId: roomId, fn: "f", message: "spam" });

    const { recentErrors } = await t.withIdentity(SUPER).query(api.ops.liveOverview, {});
    expect(recentErrors).toHaveLength(1);
    expect(recentErrors[0]).toMatchObject({ fn: "auctions:placeBid", email: ORG.email });
    expect(recentErrors[0].message.length).toBeLessThanOrEqual(300);
  });

  test("reports are rate-limited per user", async () => {
    const t = convexTest(schema, modules);
    const { roomId } = await setup(t);
    for (let i = 0; i < 40; i++) {
      await t.withIdentity(ORG).mutation(api.ops.reportClientError, { auctionRoomId: roomId, fn: "f", message: `e${i}` });
    }
    const errors = await t.run((ctx) => ctx.db.query("clientErrors").collect());
    expect(errors).toHaveLength(30);
  });
});

// AUDIT 2026-12 F-16: errors anywhere in the app reach the live-ops panel,
// not only the auction console's.
describe("error reports from outside an auction", () => {
  test("any signed-in user can report one, with the page it happened on; anonymous callers are ignored", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    await t.withIdentity(STRANGER).mutation(api.ops.reportClientError, {
      fn: "pdf:playerCards",
      message: "Failed to fetch",
      page: "/tournament/abc/players",
    });
    await t.mutation(api.ops.reportClientError, { fn: "window", message: "anon", page: "/" });

    const { recentErrors } = await t.withIdentity(SUPER).query(api.ops.liveOverview, {});
    expect(recentErrors).toHaveLength(1);
    expect(recentErrors[0]).toMatchObject({
      fn: "pdf:playerCards",
      message: "Failed to fetch",
      page: "/tournament/abc/players",
      email: STRANGER.email,
    });
  });

  test("a deactivated user's reports are ignored, and pages are capped", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    await t.withIdentity(OWNER).mutation(api.ops.reportClientError, { fn: "f", message: "m", page: `/${"p".repeat(500)}` });
    await t.run(async (ctx) => {
      const user = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", STRANGER.email)).first();
      await ctx.db.patch(user!._id, { deactivatedAt: 1 });
    });
    await t.withIdentity(STRANGER).mutation(api.ops.reportClientError, { fn: "f", message: "m" });

    const errors = await t.run((ctx) => ctx.db.query("clientErrors").collect());
    expect(errors).toHaveLength(1);
    expect(errors[0].page!.length).toBeLessThanOrEqual(200);
  });
});

// AUDIT 2026-12 F-16: a payment Razorpay took that we didn't apply is listed
// until a super-admin marks it handled, instead of scrolling out of the log.
describe("payments needing attention", () => {
  test("which webhook outcomes need someone to look", () => {
    expect(webhookNeedsAttention("not applied: unknown order")).toBe(true);
    expect(webhookNeedsAttention("not applied: amount mismatch")).toBe(true);
    expect(webhookNeedsAttention("not applied: registration is rejected; refund due")).toBe(true);
    expect(webhookNeedsAttention("not configured")).toBe(true);
    // Razorpay retries a payment we already applied: nothing to do.
    expect(webhookNeedsAttention("not applied: already paid")).toBe(false);
    expect(webhookNeedsAttention("applied")).toBe(false);
    expect(webhookNeedsAttention("invalid signature")).toBe(false);
    expect(webhookNeedsAttention("ignored event")).toBe(false);
  });

  test("a payment that wasn't applied is listed until a super-admin marks it handled", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    expect((await postUnknownRegistrationPayment(t, "order_lost")).status).toBe(200);

    const asSuper = t.withIdentity(SUPER);
    let { paymentsNeedingAttention } = await asSuper.query(api.ops.liveOverview, {});
    expect(paymentsNeedingAttention).toEqual([
      expect.objectContaining({ orderId: "order_lost", outcome: "not applied: unknown order" }),
    ]);

    const [row] = paymentsNeedingAttention;
    await expect(t.withIdentity(ORG).mutation(api.ops.markWebhookHandled, { webhookEventId: row._id })).rejects.toThrow(
      /Admin access required/,
    );
    await asSuper.mutation(api.ops.markWebhookHandled, { webhookEventId: row._id });
    ({ paymentsNeedingAttention } = await asSuper.query(api.ops.liveOverview, {}));
    expect(paymentsNeedingAttention).toEqual([]);
    // Still in the webhook log, and the handling is audited.
    expect((await asSuper.query(api.ops.liveOverview, {})).webhooks[0]).toMatchObject({ orderId: "order_lost" });
    const log = await t.run((ctx) => ctx.db.query("auditLogs").filter((q) => q.eq(q.field("action"), "mark_webhook_handled")).first());
    expect(log).toMatchObject({ userEmail: SUPER.email, targetId: row._id });
  });

  test("the daily purge keeps one nobody has handled yet", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    await postUnknownRegistrationPayment(t, "order_old");
    await t.fetch("/razorpay/webhook", { method: "POST", headers: { "X-Razorpay-Signature": "bad" }, body: "{}" });
    vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000);
    await t.mutation(internal.ops.purgeOld, {});

    const left = await t.run((ctx) => ctx.db.query("webhookEvents").collect());
    expect(left.map((w) => w.orderId)).toEqual(["order_old"]);
  });
});

describe("webhook log", () => {
  test("every webhook is recorded, including bad signatures", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    await t.fetch("/razorpay/webhook", {
      method: "POST",
      headers: { "X-Razorpay-Signature": "bad" },
      body: JSON.stringify({ event: "order.paid" }),
    });

    const { webhooks } = await t.withIdentity(SUPER).query(api.ops.liveOverview, {});
    expect(webhooks[0]).toMatchObject({ outcome: "invalid signature" });
  });
});

describe("liveOverview", () => {
  test("is super-admin only", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    await expect(t.withIdentity(ORG).query(api.ops.liveOverview, {})).rejects.toThrow(/Admin access required/);
  });

  test("lists live rooms, the WhatsApp queue and refunds due", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    await t.run(async (ctx) => {
      const userId = (await ctx.db.query("users").first())!._id;
      await ctx.db.insert("paymentOrders", {
        tournamentId,
        tier: "club",
        amount: 99_900,
        razorpayOrderId: "o1",
        status: "paid",
        refundDue: true,
        createdBy: userId,
        createdAt: Date.now(),
      });
    });

    const overview = await t.withIdentity(SUPER).query(api.ops.liveOverview, {});
    expect(overview.rooms).toHaveLength(1);
    expect(overview.rooms[0]).toMatchObject({ tournamentName: "Ops Cup", status: "live" });
    expect(overview.whatsapp).toMatchObject({ queued: 0, failed: 0 });
    expect(overview.refundsDue).toMatchObject({ plans: 1, registrations: 0 });
  });
});

describe("ops:consumeRouteQuota — per-user limits for the upload and image-proxy routes (SEC-009)", () => {
  test("counts per signed-in user and route, and refuses past the limit", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    const asOrg = t.withIdentity(ORG);
    for (let i = 0; i < 60; i++) {
      expect(await asOrg.mutation(api.ops.consumeRouteQuota, { route: "upload" })).toBe(true);
    }
    expect(await asOrg.mutation(api.ops.consumeRouteQuota, { route: "upload" })).toBe(false);
    // Another route, and another user, have their own windows.
    expect(await asOrg.mutation(api.ops.consumeRouteQuota, { route: "imageProxy" })).toBe(true);
    expect(await t.withIdentity(OWNER).mutation(api.ops.consumeRouteQuota, { route: "upload" })).toBe(true);
  });

  test("anyone not signed in is refused", async () => {
    const t = convexTest(schema, modules);
    await setup(t);
    expect(await t.mutation(api.ops.consumeRouteQuota, { route: "upload" })).toBe(false);
  });
});
