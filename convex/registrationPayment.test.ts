// AUDIT 2026-12 F-14: the registration payment rules in one pure module.
// Each case is a registration state; together they pin the state machine
// that convex/registrations.ts runs on.
import { describe, expect, test } from "vitest";
import {
  canPay,
  owesFee,
  paidPatch,
  proofAwaitsCheck,
  qrPaymentOnly,
  readyForReview,
  statusAfterUnapprove,
  statusBeforeRejection,
  statusForPayer,
  type PaymentState,
} from "./registrationPayment";

const unpaid: PaymentState = { status: "pending_payment", fee: 200 };
const paid: PaymentState = { status: "paid", fee: 200, paymentMethod: "razorpay", paymentRef: "pay_1" };
const approvedPaid: PaymentState = { status: "approved", fee: 200, paymentMethod: "razorpay", paymentRef: "pay_1" };
const approvedOwing: PaymentState = { status: "approved", fee: 200, paymentPending: true };
const approvedWithProof: PaymentState = {
  status: "approved",
  fee: 200,
  paymentPending: true,
  paymentMethod: "qr",
  paymentProofUrl: "https://res.cloudinary.com/demo/image/upload/proof.jpg",
};
const rejected: PaymentState = { status: "rejected", fee: 200 };

describe("who still owes the fee, and who can pay it now", () => {
  test.each([
    ["unpaid", unpaid, true, true],
    ["paid", paid, false, false],
    ["approved and paid", approvedPaid, false, false],
    ["approved before paying", approvedOwing, true, true],
    // Owes it, but a reviewer must check the screenshot before another payment.
    ["approved, screenshot waiting", approvedWithProof, true, false],
    ["rejected", rejected, false, false],
  ])("%s", (_label, state, owes, pays) => {
    expect(owesFee(state)).toBe(owes);
    expect(canPay(state)).toBe(pays);
  });
});

describe("proofAwaitsCheck", () => {
  test("only an approved, still-owing QR entry with a screenshot", () => {
    expect(proofAwaitsCheck(approvedWithProof)).toBe(true);
    expect(proofAwaitsCheck({ ...approvedWithProof, paymentProofUrl: undefined })).toBe(false);
    expect(proofAwaitsCheck({ ...approvedWithProof, paymentMethod: "offline" })).toBe(false);
    expect(proofAwaitsCheck({ ...approvedWithProof, paymentPending: undefined })).toBe(false);
    // Before approval a screenshot entry is "paid" and reviewed as such.
    expect(proofAwaitsCheck({ ...approvedWithProof, status: "paid", paymentPending: undefined })).toBe(false);
  });
});

describe("paidPatch", () => {
  test("an unpaid entry becomes paid; an approved one stays approved and stops owing", () => {
    expect(paidPatch(unpaid)).toEqual({ status: "paid" });
    expect(paidPatch(approvedOwing)).toEqual({ paymentPending: undefined });
    expect(paidPatch(approvedWithProof)).toEqual({ paymentPending: undefined });
  });
});

describe("readyForReview", () => {
  test("paid entries, and approved ones whose screenshot needs checking", () => {
    expect([unpaid, paid, approvedPaid, approvedOwing, approvedWithProof, rejected].map(readyForReview)).toEqual([
      false,
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  test("a possible double payment needs a reviewer too, approved or not", () => {
    expect(readyForReview({ ...approvedPaid, possibleDoublePayment: true })).toBe(true);
    expect(readyForReview({ ...approvedPaid, possibleDoublePayment: undefined })).toBe(false);
  });
});

describe("statusForPayer", () => {
  test("approved before paying pays like an unpaid entry; otherwise the stored status", () => {
    expect(statusForPayer(approvedOwing)).toBe("pending_payment");
    expect(statusForPayer(unpaid)).toBe("pending_payment");
    expect(statusForPayer(approvedWithProof)).toBe("approved");
    expect(statusForPayer(paid)).toBe("paid");
  });
});

describe("statusAfterUnapprove", () => {
  test("back to awaiting payment if it still owes, else ready for review", () => {
    expect(statusAfterUnapprove(approvedOwing)).toBe("pending_payment");
    expect(statusAfterUnapprove(approvedPaid)).toBe("paid");
    // The screenshot is reviewed before approval instead.
    expect(statusAfterUnapprove(approvedWithProof)).toBe("paid");
  });
});

describe("statusBeforeRejection", () => {
  test("the recorded status wins", () => {
    expect(statusBeforeRejection({ ...rejected, statusBeforeReject: "pending_payment", paymentRef: "pay_1" })).toBe("pending_payment");
    expect(statusBeforeRejection({ ...rejected, statusBeforeReject: "paid" })).toBe("paid");
  });

  test("older entries: paid if free or any payment is on it", () => {
    expect(statusBeforeRejection(rejected)).toBe("pending_payment");
    expect(statusBeforeRejection({ ...rejected, fee: 0 })).toBe("paid");
    expect(statusBeforeRejection({ ...rejected, paymentRef: "pay_1" })).toBe("paid");
    expect(statusBeforeRejection({ ...rejected, paymentMethod: "qr" })).toBe("paid");
    expect(statusBeforeRejection({ ...rejected, paymentMethod: "offline" })).toBe("pending_payment");
  });
});

describe("qrPaymentOnly", () => {
  test("only while a QR is set, so removing it never leaves no way to pay", () => {
    expect(qrPaymentOnly({ qrPaymentOnly: true, paymentQrUrl: "https://example.com/qr.png" })).toBe(true);
    expect(qrPaymentOnly({ qrPaymentOnly: true })).toBe(false);
    expect(qrPaymentOnly({ qrPaymentOnly: false, paymentQrUrl: "https://example.com/qr.png" })).toBe(false);
    expect(qrPaymentOnly({})).toBe(false);
  });
});
