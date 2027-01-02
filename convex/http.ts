// convex/http.ts - HTTP endpoints. Razorpay posts plan and registration-fee
// payments here:
//   <CONVEX_SITE_URL>/razorpay/webhook   (set RAZORPAY_WEBHOOK_SECRET in Convex env)
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { verifyRazorpaySignature } from "./razorpaySignature";

const http = httpRouter();

/** The parsed body, or null when it isn't JSON. */
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

http.route({
  path: "/razorpay/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      console.error("RAZORPAY_WEBHOOK_SECRET is not set; refusing webhook");
      await ctx.runMutation(internal.ops.recordWebhook, { event: "unknown", outcome: "not configured" });
      return new Response("Webhook not configured", { status: 500 });
    }

    // Verify against the raw body exactly as sent, before parsing anything.
    const rawBody = await request.text();
    const ok = await verifyRazorpaySignature(rawBody, request.headers.get("X-Razorpay-Signature"), secret);
    if (!ok) {
      await ctx.runMutation(internal.ops.recordWebhook, { event: "unknown", outcome: "invalid signature" });
      return new Response("Invalid signature", { status: 401 });
    }

    // Signed but unparseable: record it and answer 200, so Razorpay doesn't
    // retry a body that will never parse (AUDIT 2026-11 REL-004).
    const event = parseJson(rawBody) as {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; amount?: number; order_id?: string } };
        order?: { entity?: { id?: string; notes?: { tournamentId?: string; registrationId?: string } } };
      };
    } | null;
    if (event === null) {
      await ctx.runMutation(internal.ops.recordWebhook, { event: "unknown", outcome: "malformed payload" });
      return Response.json({ ignored: "malformed payload" });
    }
    if (event.event !== "order.paid") {
      await ctx.runMutation(internal.ops.recordWebhook, { event: event.event ?? "unknown", outcome: "ignored event" });
      return Response.json({ ignored: event.event ?? "unknown" });
    }

    const payment = event.payload?.payment?.entity;
    const order = event.payload?.order?.entity;
    const razorpayOrderId = order?.id ?? payment?.order_id;
    if (!payment?.id || payment.amount === undefined || !razorpayOrderId) {
      await ctx.runMutation(internal.ops.recordWebhook, { event: event.event, outcome: "incomplete payload" });
      return Response.json({ ignored: "incomplete payload" });
    }

    // 200 even when not applied, so Razorpay doesn't retry a payment we have
    // deliberately ignored (mismatch) or already applied (replay). Orders for
    // a registration fee carry notes.registrationId; plan upgrades don't.
    const registrationId = order?.notes?.registrationId;
    const result = registrationId
      ? await ctx.runMutation(internal.registrations.applyRegistrationPayment, {
          razorpayOrderId,
          paymentId: payment.id,
          amount: payment.amount,
          notesRegistrationId: registrationId,
        })
      : await ctx.runMutation(internal.payments.applyRazorpayPayment, {
          razorpayOrderId,
          paymentId: payment.id,
          amount: payment.amount,
          notesTournamentId: order?.notes?.tournamentId,
        });
    if (!result.applied) console.warn(`Razorpay ${razorpayOrderId}: ${result.reason}`);
    await ctx.runMutation(internal.ops.recordWebhook, {
      event: event.event,
      orderId: razorpayOrderId,
      outcome: result.applied ? "applied" : `not applied: ${result.reason}`,
    });
    return Response.json(result);
  }),
});

export default http;
