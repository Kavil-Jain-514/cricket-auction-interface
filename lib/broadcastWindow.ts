// lib/broadcastWindow.ts
/**
 * Preview a broadcast overlay in its own window (not a tab), so it can be
 * dragged to a projector or captured while the console stays put. 16:9, like
 * the overlay's stage.
 *
 * `noopener` is not passed as a feature: Chrome then ignores the size and
 * opens a tab. The opener is cut afterwards instead, to the same effect.
 */
export function openBroadcastWindow(url: string): void {
  const win = window.open(url, '_blank', 'popup=yes,width=1280,height=720');
  if (win) win.opener = null;
}
