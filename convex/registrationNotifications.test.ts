/// <reference types="vite/client" />
// Phase 10: WhatsApp on registration and on approval, through the same
// outbox as "player sold": never blocks the request, never sends twice,
// consent and opt-outs respected. Sent through Vartalaap (MarketingZilla).
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.{ts,js}", "!./**/*.test.{ts,js}"]);

const OWNER = { email: "owner@test.com", subject: "owner|1" };
const AUCTIONEER = { email: "auctioneer@test.com", subject: "auctioneer|1" };
const VARTALAAP_URL = "https://api.vartalaap.io/api/v2/broadcast/api/send";

async function setup(t: ReturnType<typeof convexTest>, settings: Record<string, unknown> = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const owner = await ctx.db.insert("users", { email: OWNER.email, createdAt: now });
    const auctioneer = await ctx.db.insert("users", { email: AUCTIONEER.email, createdAt: now });
    const tournamentId = await ctx.db.insert("tournaments", {
      name: "Msg Cup",
      createdBy: owner,
      status: "setup",
      settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 5, registrationOpen: true, ...settings },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: owner, role: "owner", createdAt: now });
    await ctx.db.insert("tournamentStaff", { tournamentId, userId: auctioneer, role: "auctioneer", createdAt: now });
    return { tournamentId };
  });
}

const entry = (tournamentId: string, over: Record<string, unknown> = {}) => ({
  tournamentId: tournamentId as never,
  name: "Ravi Kumar",
  age: 24,
  role: ["Bowler"],
  battingBowlingHand: "Right-handed" as const,
  phoneNumber: "98765 43210",
  consentWhatsApp: true,
  website: "",
  ...over,
});

const outbox = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("notifications").collect());

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What Vartalaap answers when it accepts a message. */
const accepted = (id: string) => Response.json({ success: "true", submitted_message_id: id });

beforeEach(() => {
  vi.useFakeTimers();
  process.env.VARTALAAP_API_KEY = "test-key";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ["VARTALAAP_API_KEY", "VARTALAAP_USER_NAME", "VARTALAAP_SOURCE_REGISTERED", "APP_URL", "WHATSAPP_PROVIDER", "WHATSAPP_NOTIFICATIONS_ENABLED"]) {
    delete process.env[key];
  }
});

describe("registration messages", () => {
  test("registering queues one 'received' message and sends it to Vartalaap's registration_received campaign", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    const fetchMock = vi.fn(async () => accepted("v.r1"));
    vi.stubGlobal("fetch", fetchMock);

    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [row] = await outbox(t);
    expect(row).toMatchObject({ kind: "registration_received", status: "sent", messageId: "v.r1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(VARTALAAP_URL);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({
      apiKey: "test-key",
      campaignName: "registration_received_v2",
      destination: "+919876543210",
      userName: "MarketingZilla",
      templateParams: ["Msg Cup", "Ravi Kumar"],
      source: "API Broadcast : 33631cf8-ece4-448e-b17f-8856a473415c",
      media: [],
      buttons: [],
      carouselCards: [],
      location: [],
      limitedTimeOffer: [],
    });
  });

  test("approval sends tournament, name, auction time and the watch-live link", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    // 13:30 UTC is 7:00 PM in India.
    await t.run((ctx) => ctx.db.patch(tournamentId, { slug: "msg-cup", auctionAt: Date.UTC(2027, 0, 10, 13, 30) }));
    const fetchMock = vi.fn(async () => accepted("v.a1"));
    vi.stubGlobal("fetch", fetchMock);
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registrationId! });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies.find((b) => b.campaignName === "registration_approved_v2")?.templateParams).toEqual([
      "Msg Cup",
      "Ravi Kumar",
      "Sun 10 Jan 2027, 7:00 PM IST",
      "https://bid11pro.kaviljain.com/auction/msg-cup",
    ]);
  });

  test("no auction time yet: 'To be announced'; no link name: the id link; APP_URL sets the site", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    process.env.APP_URL = "https://staging.example.com/";
    const fetchMock = vi.fn(async () => accepted("v.a2"));
    vi.stubGlobal("fetch", fetchMock);
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registrationId! });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies.find((b) => b.campaignName === "registration_approved_v2")?.templateParams.slice(2)).toEqual([
      "To be announced",
      `https://staging.example.com/auction/${tournamentId}`,
    ]);
  });

  test("VARTALAAP_SOURCE_* overrides a campaign's source", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    process.env.VARTALAAP_SOURCE_REGISTERED = "API Broadcast : new-registered";
    const fetchMock = vi.fn(async () => accepted("v.s"));
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.source).toBe("API Broadcast : new-registered");
  });

  test("approval goes to the registration_approved campaign; VARTALAAP_USER_NAME overrides the account name", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    process.env.VARTALAAP_USER_NAME = "OtherAccount";
    const fetchMock = vi.fn(async () => accepted("v.a1"));
    vi.stubGlobal("fetch", fetchMock);
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registrationId! });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies.find((b) => b.campaignName === "registration_approved_v2")).toMatchObject({
      userName: "OtherAccount",
      source: "API Broadcast : bf0b3528-8a36-4e1d-b47a-1f83479f05df",
    });
  });

  test("without VARTALAAP_API_KEY nothing is sent and the message is skipped as not configured", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    delete process.env.VARTALAAP_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await outbox(t))[0]).toMatchObject({ status: "skipped", lastError: "not_configured" });
  });

  test("a 200 that Vartalaap marks unsuccessful is retried, never counted as sent", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: "false", message: "Campaign not live" })));
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await outbox(t);
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
    expect(row.lastError).toContain("Campaign not live");
    expect(row.lastError).not.toContain("test-key");
  });

  test("approving queues one 'approved' message; approving can't send it twice", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => accepted("v.x")));
    await t.mutation(api.registrations.submit, entry(tournamentId));
    const [registration] = await t.withIdentity(OWNER).query(api.registrations.list, { tournamentId });
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registration._id });
    await expect(t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registration._id })).rejects.toThrow();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const rows = await outbox(t);
    expect(rows.map((r) => r.kind).sort()).toEqual(["registration_approved", "registration_received"]);
    expect(rows.find((r) => r.kind === "registration_approved")?.playerId).toBeDefined();
  });

  test("no consent, no message; the registration still succeeds", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    await t.mutation(api.registrations.submit, entry(tournamentId, { consentWhatsApp: false }));
    expect(await outbox(t)).toEqual([]);
  });

  test("a WhatsApp outage never fails registration; the message is retried, then marked failed", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const res = await t.mutation(api.registrations.submit, entry(tournamentId));
    expect(res.success).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await outbox(t);
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(5);
    expect(row.lastError).toContain("vartalaap_503");
  });

  test("the organiser sees message status and can resend a failed one; others can't", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [status] = await t.withIdentity(OWNER).query(api.notifications.listForTournament, { tournamentId });
    expect(status).toMatchObject({ kind: "registration_received", status: "failed" });
    await expect(t.withIdentity(AUCTIONEER).query(api.notifications.listForTournament, { tournamentId })).rejects.toThrow(/access/);
    await expect(t.withIdentity(AUCTIONEER).mutation(api.notifications.resend, { notificationId: status._id })).rejects.toThrow(/access/);

    const fetchMock = vi.fn(async () => accepted("v.again"));
    vi.stubGlobal("fetch", fetchMock);
    await t.withIdentity(OWNER).mutation(api.notifications.resend, { notificationId: status._id });
    // A second click before it sends doesn't queue another message.
    await expect(t.withIdentity(OWNER).mutation(api.notifications.resend, { notificationId: status._id })).rejects.toThrow(/Only failed/);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await outbox(t))[0]).toMatchObject({ status: "sent", messageId: "v.again" });
    const audit = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audit.some((a) => a.action === "resend_whatsapp")).toBe(true);
  });

  test("the log provider sends nothing over the network (local development)", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    process.env.WHATSAPP_PROVIDER = "log";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await outbox(t))[0].status).toBe("sent");
  });
});

describe("a registration with a fee is confirmed only once the fee is covered", () => {
  const QR = "https://res.cloudinary.com/demo/image/upload/qr.png";
  const PROOF = "https://res.cloudinary.com/demo/image/upload/proof.png";
  const RAZORPAY_SECRET = "whsec_test";
  const kinds = async (t: ReturnType<typeof convexTest>) => (await outbox(t)).map((r) => r.kind).sort();

  async function razorpayPaid(t: ReturnType<typeof convexTest>, registrationId: string) {
    const body = JSON.stringify({
      event: "order.paid",
      payload: {
        payment: { entity: { id: "pay_1", amount: 30_000, order_id: "o1" } },
        order: { entity: { id: "o1", amount: 30_000, notes: { registrationId } } },
      },
    });
    return await t.fetch("/razorpay/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": await hmacHex(RAZORPAY_SECRET, body) },
      body,
    });
  }

  beforeEach(() => {
    process.env.RAZORPAY_WEBHOOK_SECRET = RAZORPAY_SECRET;
  });
  afterEach(() => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  });

  test("submitting and leaving without paying sends nothing", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t, { registrationFee: 300, paymentQrUrl: QR });
    const res = await t.mutation(api.registrations.submit, entry(tournamentId));
    expect(res).toMatchObject({ needsPayment: true, fee: 300 });
    expect(await outbox(t)).toEqual([]);
  });

  test("uploading the QR payment screenshot confirms it, once", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t, { registrationFee: 300, paymentQrUrl: QR });
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.mutation(api.registrations.submitPaymentProof, { registrationId: registrationId!, proofUrl: PROOF });
    expect(await kinds(t)).toEqual(["registration_received"]);
    // The owner confirming the screenshot doesn't send it again.
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registrationId! });
    expect(await kinds(t)).toEqual(["registration_approved", "registration_received"]);
  });

  test("a verified Razorpay payment confirms it", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t, { registrationFee: 300 });
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.mutation(api.registrations.recordOrder, { registrationId: registrationId!, razorpayOrderId: "o1", amount: 30_000 });
    expect(await outbox(t)).toEqual([]);
    expect((await razorpayPaid(t, registrationId!)).status).toBe(200);
    expect(await kinds(t)).toEqual(["registration_received"]);
  });

  test("choosing to pay offline sends nothing until the organiser marks the fee received", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t, { registrationFee: 300, paymentQrUrl: QR });
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.mutation(api.registrations.chooseOfflinePayment, { registrationId: registrationId! });
    expect(await outbox(t)).toEqual([]);
    await t.withIdentity(OWNER).mutation(api.registrations.markPaid, { registrationId: registrationId! });
    expect(await kinds(t)).toEqual(["registration_received"]);
  });

  test("an entry the organiser approved before it was paid gets the approval message, not a second confirmation", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t, { registrationFee: 300, paymentQrUrl: QR });
    const { registrationId } = await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.withIdentity(OWNER).mutation(api.registrations.approve, { registrationId: registrationId! });
    await t.mutation(api.registrations.submitPaymentProof, { registrationId: registrationId!, proofUrl: PROOF });
    await t.withIdentity(OWNER).mutation(api.registrations.markPaid, { registrationId: registrationId! });
    expect(await kinds(t)).toEqual(["registration_approved"]);
  });
});

describe("opt-outs and the old Meta webhook", () => {
  test("a number that replied STOP before the switch is still never messaged", async () => {
    const t = convexTest(schema, modules);
    const { tournamentId } = await setup(t);
    await t.run((ctx) => ctx.db.insert("whatsappOptOuts", { phone: "919876543210", at: Date.now() }));
    const fetchMock = vi.fn(async () => accepted("v.1"));
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(api.registrations.submit, entry(tournamentId));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await outbox(t))[0]).toMatchObject({ status: "skipped", lastError: "opted_out" });
  });

  test("the Meta webhook is gone", async () => {
    const t = convexTest(schema, modules);
    const get = await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42", { method: "GET" });
    const post = await t.fetch("/whatsapp/webhook", { method: "POST", body: "{}" });
    expect([get.status, post.status]).toEqual([404, 404]);
  });
});
