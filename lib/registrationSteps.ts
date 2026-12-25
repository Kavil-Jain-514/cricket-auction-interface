import { formatRupees } from "@/convex/bidRules";

/**
 * The screens after a registration is submitted (app/(app)/register/[tournamentId]).
 * "qr": showing the QR, waiting for the screenshot. "offline": paying in person.
 * "saved": an earlier attempt whose answer was lost turned out to have been
 * saved, so there is no registration id to pay against here.
 */
export type PayStep = "choose" | "qr" | "offline" | "paid" | "saved";

/** Where a paid registration is: step 1 (details) or 2 (payment) of 2. */
export type PaymentProgress = { current: 1 | 2; done: boolean };

/** The submit button: a paid registration goes on to payment, so it says so. */
export function submitLabel(fee: number, submitting: boolean): string {
  if (fee > 0) return submitting ? "Saving your details…" : `Continue to payment · ${formatRupees(fee)}`;
  return submitting ? "Submitting…" : "Register";
}

/** The fee note at the top of the form: how much, that it comes next, and how it is paid. */
export function feeNotice(opts: { label: string; fee: number; paysByQr: boolean; qrOnly: boolean }): string {
  const how = opts.paysByQr ? "by scanning the organiser's QR" : "online";
  return `${opts.label}: ${formatRupees(opts.fee)}. After your details you'll pay it on the next screen, ${how}${opts.qrOnly ? "" : " or in person"}.`;
}

/**
 * The step indicator to show, or null for none: a free registration has only
 * one step, and the offline and saved-earlier screens end without paying here.
 * Without `step` this is the form itself.
 */
export function paymentProgress(opts: { fee: number; step?: PayStep }): PaymentProgress | null {
  if (opts.fee <= 0) return null;
  switch (opts.step) {
    case undefined:
      return { current: 1, done: false };
    case "choose":
    case "qr":
      return { current: 2, done: false };
    case "paid":
      return { current: 2, done: true };
    default:
      return null;
  }
}

/**
 * The heading after submitting. Only a free or paid entry is registered: one
 * still owing the fee (paying in person, or saved on an earlier try) isn't
 * until the organiser marks it received (convex/registrations.ts).
 */
export function doneHeading(step: "paid" | "offline" | "saved", needsPayment: boolean): string {
  if (step === "offline") return "Almost done: pay in person";
  if (step === "saved" && needsPayment) return "Your details are saved";
  return "You're registered";
}

/** Closing the page on these screens leaves the entry unpaid, so not registered: the browser asks first. */
export function warnsBeforeLeaving(step: PayStep | undefined): boolean {
  return step === "choose" || step === "qr";
}
