import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReleaseTimer } from "./releaseTimer";

// AUDIT 2026-12 F-11: the auction console's short bid lock is released by a
// timer that is tracked, restarted on each tap, and cancelled on unmount.
describe("createReleaseTimer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("releases once, after the delay", () => {
    const release = vi.fn();
    const timer = createReleaseTimer(300, release);
    timer.start();
    vi.advanceTimersByTime(299);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("a second start replaces the first, so an earlier tap can't release a later lock early", () => {
    const release = vi.fn();
    const timer = createReleaseTimer(300, release);
    timer.start();
    vi.advanceTimersByTime(200);
    timer.start();
    vi.advanceTimersByTime(200);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("cancel (on unmount) stops a pending release", () => {
    const release = vi.fn();
    const timer = createReleaseTimer(300, release);
    timer.start();
    timer.cancel();
    vi.advanceTimersByTime(1_000);
    expect(release).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
