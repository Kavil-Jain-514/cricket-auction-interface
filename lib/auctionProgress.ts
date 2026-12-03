/** Room fields that say which round is on and how far through it we are. */
export interface ProgressRoom {
  auctionPhase?: string;
  roundNumber?: number;
  unsoldCursor?: number;
  unsoldRoundTotal?: number;
}

export interface AuctionProgress {
  /** "Main Round" or "Unsold Round N". */
  label: string;
  /** Players put up so far in this round, including the one on the block. */
  current: number;
  /** Players in this round. */
  total: number;
  unsold: boolean;
}

/**
 * The "X / N" counter shown on the auction page and the broadcast overlay.
 * Main round: players put up so far, of everyone in the auction.
 * Unsold rounds: the round's queue cursor, of that round's queue.
 */
export function auctionProgress(
  room: ProgressRoom,
  stats: { total: number; pending: number } | undefined | null,
): AuctionProgress | null {
  const unsold = room.auctionPhase === 'unsold';
  const total = unsold ? (room.unsoldRoundTotal ?? 0) : (stats?.total ?? 0);
  if (total <= 0) return null;
  const current = unsold
    ? Math.min(total, Math.max(0, room.unsoldCursor ?? 0))
    : Math.max(0, total - (stats?.pending ?? 0));
  const label = unsold ? `Unsold Round ${Math.max(1, (room.roundNumber ?? 1) - 1)}` : 'Main Round';
  return { label, current, total, unsold };
}

/** True only on the live switch into the unsold round (not when joining mid-round). */
export function startsUnsoldRound(previousPhase: string | null | undefined, phase: string | null | undefined): boolean {
  return Boolean(previousPhase) && previousPhase !== 'unsold' && phase === 'unsold';
}
