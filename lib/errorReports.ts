// Browser error reports for the super-admin live-ops panel (AUDIT 2026-12
// F-16). components/ErrorReporter.tsx sends them through
// ops:reportClientError; code that catches a failure the user only sees as a
// toast (a PDF, a ZIP, an export) calls reportAppError so it is seen there too.
import { ConvexError } from "convex/values";
import { getErrorMessage } from "./utils";

export type ErrorReport = { fn: string; message: string; page?: string };

/** The same error from the same place is sent at most once in this window. */
const DEDUPE_MS = 60_000;
/** Distinct errors remembered for de-duplication. */
const MAX_REMEMBERED = 100;

/**
 * The error as the operator needs it: the raw message (getErrorMessage
 * rewrites network and validator errors for users), except a ConvexError,
 * whose text is what the user was shown.
 */
function messageOf(error: unknown): string {
  if (error instanceof ConvexError) return getErrorMessage(error, "Unknown error");
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return "Unknown error";
}

/** Browser warnings and opaque cross-origin errors: nothing anyone can act on. */
export function isNoise(message: string): boolean {
  return message.startsWith("ResizeObserver loop") || message === "Script error." || message === "Script error";
}

/** The page to record: the path only, with a one-time invite token taken out. */
export function reportablePage(pathname: string): string {
  return pathname.startsWith("/join/") ? "/join/:token" : pathname;
}

/**
 * A report function that sends each distinct error once a minute and never
 * throws: reporting must not become a second failure.
 */
export function createErrorReporter(
  send: (report: ErrorReport) => Promise<unknown>,
  { now = Date.now }: { now?: () => number } = {},
) {
  const lastSent = new Map<string, number>();
  return (fn: string, error: unknown, page?: string): void => {
    const message = messageOf(error);
    if (isNoise(message)) return;
    const key = `${fn}\n${message}`;
    const at = now();
    const previous = lastSent.get(key);
    if (previous !== undefined && at - previous < DEDUPE_MS) return;
    lastSent.delete(key);
    lastSent.set(key, at);
    if (lastSent.size > MAX_REMEMBERED) lastSent.delete(lastSent.keys().next().value!);
    try {
      void send({ fn, message, page }).catch(() => {});
    } catch {
      // A send that throws synchronously is as harmless as one that rejects.
    }
  };
}

type Sink = (fn: string, error: unknown) => void;
let sink: Sink | null = null;

/** Where reportAppError goes (ErrorReporter sets it while signed in). Returns an unset function. */
export function setErrorSink(next: Sink | null): () => void {
  sink = next;
  return () => {
    if (sink === next) sink = null;
  };
}

/** Report a caught failure to the live-ops panel. Safe to call anywhere, any time. */
export function reportAppError(fn: string, error: unknown): void {
  try {
    sink?.(fn, error);
  } catch {
    // Never let reporting break the caller.
  }
}
