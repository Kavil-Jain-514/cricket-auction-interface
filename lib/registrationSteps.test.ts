import { describe, expect, test } from "vitest";
import { doneHeading, feeNotice, paymentProgress, submitLabel, warnsBeforeLeaving } from "./registrationSteps";

describe("submitLabel", () => {
  test("a paid registration says the next step is payment, with the amount", () => {
    expect(submitLabel(200, false)).toBe("Continue to payment · ₹200");
    expect(submitLabel(1500, false)).toBe("Continue to payment · ₹1,500");
  });

  test("a free registration just registers", () => {
    expect(submitLabel(0, false)).toBe("Register");
  });

  test("while submitting it says so, paid or free", () => {
    expect(submitLabel(200, true)).toBe("Saving your details…");
    expect(submitLabel(0, true)).toBe("Submitting…");
  });
});

describe("feeNotice", () => {
  test("names the fee, that it comes next, and how it is paid", () => {
    expect(feeNotice({ label: "Registration fee", fee: 200, paysByQr: true, qrOnly: false })).toBe(
      "Registration fee: ₹200. After your details you'll pay it on the next screen, by scanning the organiser's QR or in person.",
    );
    expect(feeNotice({ label: "Couple registration fee", fee: 500, paysByQr: true, qrOnly: true })).toBe(
      "Couple registration fee: ₹500. After your details you'll pay it on the next screen, by scanning the organiser's QR.",
    );
    expect(feeNotice({ label: "Registration fee", fee: 200, paysByQr: false, qrOnly: false })).toBe(
      "Registration fee: ₹200. After your details you'll pay it on the next screen, online or in person.",
    );
  });
});

describe("paymentProgress", () => {
  test("the form is step 1 of 2 when there is a fee, and has no steps when free", () => {
    expect(paymentProgress({ fee: 200 })).toEqual({ current: 1, done: false });
    expect(paymentProgress({ fee: 0 })).toBeNull();
  });

  test("choosing how to pay and the QR are step 2", () => {
    expect(paymentProgress({ fee: 200, step: "choose" })).toEqual({ current: 2, done: false });
    expect(paymentProgress({ fee: 200, step: "qr" })).toEqual({ current: 2, done: false });
  });

  test("a paid entry has both steps done", () => {
    expect(paymentProgress({ fee: 200, step: "paid" })).toEqual({ current: 2, done: true });
  });

  test("free, offline and saved-earlier entries show no steps", () => {
    expect(paymentProgress({ fee: 0, step: "paid" })).toBeNull();
    expect(paymentProgress({ fee: 200, step: "offline" })).toBeNull();
    expect(paymentProgress({ fee: 200, step: "saved" })).toBeNull();
  });
});

describe("doneHeading", () => {
  test("only a free or paid entry is told it is registered", () => {
    expect(doneHeading("paid", true)).toBe("You're registered");
    expect(doneHeading("paid", false)).toBe("You're registered");
    expect(doneHeading("saved", false)).toBe("You're registered");
  });

  test("an entry still owing the fee is not", () => {
    expect(doneHeading("offline", true)).toBe("Almost done: pay in person");
    expect(doneHeading("saved", true)).toBe("Your details are saved");
  });
});

describe("warnsBeforeLeaving", () => {
  test("the payment screens warn before the page is closed; the rest don't", () => {
    expect(warnsBeforeLeaving("choose")).toBe(true);
    expect(warnsBeforeLeaving("qr")).toBe(true);
    for (const step of ["paid", "offline", "saved"] as const) expect(warnsBeforeLeaving(step)).toBe(false);
    expect(warnsBeforeLeaving(undefined)).toBe(false);
  });
});
