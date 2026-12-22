// lib/releaseTimer.ts - A single tracked timer that releases a short lock.
// The auction console locks a bid button for a moment after each tap; this
// keeps that timeout in one handle, so a new tap restarts it and unmounting
// cancels it (AUDIT 2026-12 F-11).

export interface ReleaseTimer {
  /** (Re)start the countdown: a pending release is replaced. */
  start(): void;
  /** Drop a pending release (call on unmount). */
  cancel(): void;
}

export function createReleaseTimer(delayMs: number, release: () => void): ReleaseTimer {
  let handle: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (handle !== null) clearTimeout(handle);
    handle = null;
  };
  return {
    start() {
      cancel();
      handle = setTimeout(() => {
        handle = null;
        release();
      }, delayMs);
    },
    cancel,
  };
}
