// The registration payment state machine, in one place (AUDIT 2026-12 F-14).
// Pure: no ctx, no reads. convex/registrations.ts runs it; the registrations
// page and details modal read proofAwaitsCheck from here too.
//
// States (registrations.status, plus paymentPending on approved entries):
//   pending_payment          owes the fee
//   paid                     fee received (or a QR screenshot sent), ready for review
//   approved                 a player; paymentPending = approved before paying
//   rejected                 statusBeforeReject says where an unreject goes back to

/** The registration fields the payment rules read. */
export type PaymentState = {
  status: "pending_payment" | "paid" | "approved" | "rejected";
  fee: number;
  paymentPending?: boolean;
  paymentMethod?: "razorpay" | "qr" | "offline";
  paymentRef?: string;
  paymentProofUrl?: string;
  statusBeforeReject?: "pending_payment" | "paid";
  // Razorpay applied the fee while a QR screenshot waited (F-01): a reviewer checks it.
  possibleDoublePayment?: boolean;
};

/** Still owes the fee: unpaid, or approved before paying (paymentPending). */
export function owesFee(r: Pick<PaymentState, "status" | "paymentPending">): boolean {
  return r.status === "pending_payment" || (r.status === "approved" && r.paymentPending === true);
}

/**
 * An entry approved before paying whose registrant has since uploaded a QR
 * screenshot: the fee stays pending until a reviewer checks it (markPaid).
 */
export function proofAwaitsCheck(
  r: Pick<PaymentState, "paymentPending" | "paymentMethod" | "paymentProofUrl"> & { status: string },
): boolean {
  return r.status === "approved" && r.paymentPending === true && r.paymentMethod === "qr" && r.paymentProofUrl !== undefined;
}

/** The registrant has something to pay: owes the fee and no screenshot is waiting for a reviewer. */
export function canPay(r: PaymentState): boolean {
  return owesFee(r) && !proofAwaitsCheck(r);
}

/** Fields that record the fee as received; an approved entry stays approved. */
export function paidPatch(r: Pick<PaymentState, "status">): { paymentPending: undefined } | { status: "paid" } {
  return r.status === "approved" ? { paymentPending: undefined } : { status: "paid" };
}

/**
 * Counted as ready for review: paid, approved with a screenshot to check, or
 * flagged as a possible double payment (Razorpay won while a screenshot waited).
 */
export function readyForReview(r: PaymentState): boolean {
  return r.status === "paid" || proofAwaitsCheck(r) || r.possibleDoublePayment === true;
}

/** The status the public payment step shows: approved before paying pays like an unpaid entry. */
export function statusForPayer(r: PaymentState): PaymentState["status"] {
  return canPay(r) ? "pending_payment" : r.status;
}

/**
 * Where an unapproved entry goes back to: awaiting payment if it still owes,
 * else ready for review. A screenshot waiting to be checked is reviewed
 * before approval instead.
 */
export function statusAfterUnapprove(r: PaymentState): "pending_payment" | "paid" {
  return canPay(r) ? "pending_payment" : "paid";
}

/**
 * What a rejected entry goes back to. Entries rejected before
 * statusBeforeReject existed: paid if it was free or there is a payment on it.
 */
export function statusBeforeRejection(r: PaymentState): "paid" | "pending_payment" {
  if (r.statusBeforeReject) return r.statusBeforeReject;
  const hasPayment = r.fee === 0 || r.paymentRef !== undefined || r.paymentMethod === "qr";
  return hasPayment ? "paid" : "pending_payment";
}

/**
 * Whether registrants must pay by the tournament's QR (no "pay in person").
 * Only while a QR is set, so removing the QR never leaves them no way to pay.
 */
export function qrPaymentOnly(settings: { qrPaymentOnly?: boolean; paymentQrUrl?: string }): boolean {
  return settings.qrPaymentOnly === true && !!settings.paymentQrUrl;
}
