// AUDIT 2026-12 F-16: browser errors anywhere in the app reach the live-ops
// panel (ops:reportClientError), without flooding it.
import { afterEach, describe, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { createErrorReporter, isNoise, reportAppError, reportablePage, setErrorSink } from "./errorReports";

describe("createErrorReporter", () => {
  test("sends the function name, the error's message and the page", () => {
    const send = vi.fn(() => Promise.resolve(null));
    const report = createErrorReporter(send);
    report("pdf:playerCards", new Error("Failed to fetch"), "/tournament/abc/players");
    expect(send).toHaveBeenCalledWith({ fn: "pdf:playerCards", message: "Failed to fetch", page: "/tournament/abc/players" });
  });

  test("a ConvexError reports the text the user saw", () => {
    const send = vi.fn(() => Promise.resolve(null));
    createErrorReporter(send)("players:update", new ConvexError("Player not found"));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: "Player not found" }));
  });

  test("the same error is sent once a minute, a different one straight away", () => {
    let now = 0;
    const send = vi.fn(() => Promise.resolve(null));
    const report = createErrorReporter(send, { now: () => now });
    report("f", new Error("boom"));
    report("f", new Error("boom"));
    report("f", new Error("other"));
    report("g", new Error("boom"));
    expect(send).toHaveBeenCalledTimes(3);
    now = 60_000;
    report("f", new Error("boom"));
    expect(send).toHaveBeenCalledTimes(4);
  });

  test("a failed send never throws, and noise isn't sent", async () => {
    const send = vi.fn(() => Promise.reject(new Error("offline")));
    const report = createErrorReporter(send);
    expect(() => report("f", new Error("boom"))).not.toThrow();
    await Promise.resolve();
    report("window.error", "ResizeObserver loop completed with undelivered notifications.");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("isNoise", () => {
  test("browser warnings and opaque cross-origin errors carry nothing to act on", () => {
    expect(isNoise("ResizeObserver loop limit exceeded")).toBe(true);
    expect(isNoise("Script error.")).toBe(true);
    expect(isNoise("Failed to fetch")).toBe(false);
  });
});

describe("reportablePage", () => {
  test("keeps the path, never the query or a one-time invite token", () => {
    expect(reportablePage("/tournament/abc/players")).toBe("/tournament/abc/players");
    expect(reportablePage("/join/9f2c1d7e-secret")).toBe("/join/:token");
    expect(reportablePage("/join/9f2c1d7e-secret/accept")).toBe("/join/:token");
  });
});

describe("reportAppError", () => {
  afterEach(() => setErrorSink(null));

  test("goes to the sink the app set, and does nothing without one", () => {
    expect(() => reportAppError("zip:photos", new Error("x"))).not.toThrow();
    const sink = vi.fn();
    const unset = setErrorSink(sink);
    reportAppError("zip:photos", new Error("x"));
    expect(sink).toHaveBeenCalledWith("zip:photos", expect.any(Error));
    unset();
    reportAppError("zip:photos", new Error("y"));
    expect(sink).toHaveBeenCalledTimes(1);
  });

  test("a sink that throws never breaks the caller", () => {
    setErrorSink(() => {
      throw new Error("sink broke");
    });
    expect(() => reportAppError("f", new Error("x"))).not.toThrow();
  });
});
