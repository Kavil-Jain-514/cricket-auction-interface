// lib/playerPdfCards.ts
// The cards of the players PDF on Manage Players, in grid order. Every person
// gets a card with their own details: a couple merged from two solo players
// (players:mergeCouple: its partner has a name) becomes two cards side by
// side, with the couple's player number and a "merged" tag.
// Couple tournaments: two cells a row, registered couples first, then merged
// couples (a row each), then solos; every card gives the rank (coupleRank).
import { coupleMemberNames } from "@/lib/couple";
import { coupleEntryKind, coupleRank, orderForCouplePdf } from "@/convex/coupleEntries";

/** The player fields the PDF reads (players:listByTournament, staff view). */
export interface PdfSourcePlayer {
  _id: string;
  name: string;
  photoUrl?: string;
  playerNumber?: number;
  age?: number;
  phoneNumber?: string;
  role: string | string[];
  battingBowlingHand: string;
  ranking?: number;
  partner?: {
    name?: string;
    photoUrl?: string;
    age?: number;
    phoneNumber?: string;
    role: string[];
    battingBowlingHand: string;
    ranking?: number;
  };
  /** The kept player's own name, when the couple was renamed (staff view). */
  mergedFrom?: { name: string };
}

export interface PdfPlayerCard {
  /** Unique per card: the image cache key. */
  key: string;
  /** The player row (captain tag); both cards of a merged couple share it. */
  playerId: string;
  name: string;
  photoUrl?: string;
  playerNumber?: number;
  age?: number;
  phoneNumber?: string;
  role: string | string[];
  battingBowlingHand: string;
  ranking?: number;
  /** One of a merged couple's two cards. */
  merged: boolean;
  /** Couple tournaments: "Couple rank 16.5", "Rank 8  |  Couple rank 17" (merged), "Rank 9" (solo). */
  rankText?: string;
}

/**
 * Cards in grid order for a `cols`-wide grid; null is an empty cell, left so
 * a merged pair never starts in the last column and always shares a row.
 * Couples that registered together stay one card (no second name or photo).
 */
export function pdfPlayerCards(
  players: readonly PdfSourcePlayer[],
  cols: number,
  opts: { couple?: boolean } = {},
): Array<PdfPlayerCard | null> {
  const cells: Array<PdfPlayerCard | null> = [];
  const couple = opts.couple === true;
  const entries = couple ? orderForCouplePdf(players) : players;
  const startRow = () => {
    while (cols > 1 && cells.length % cols !== 0) cells.push(null);
  };
  let previousKind: string | undefined;
  for (const p of entries) {
    const kind = coupleEntryKind(p);
    // Couple tournaments: each group (couples, merged, solos) starts a new row.
    if (couple && previousKind !== undefined && kind !== previousKind) startRow();
    previousKind = kind;
    const total = couple ? coupleRank(p) : undefined;
    const rank = (own: number | undefined): string | undefined => {
      if (!couple) return undefined;
      if (kind === "solo") return own !== undefined ? `Rank ${own}` : undefined;
      const coupleText = total !== undefined ? `Couple rank ${total}` : undefined;
      if (kind === "couple") return coupleText;
      return [own !== undefined ? `Rank ${own}` : undefined, coupleText].filter(Boolean).join("  |  ") || undefined;
    };
    const own = {
      playerId: p._id,
      playerNumber: p.playerNumber,
      photoUrl: p.photoUrl,
      age: p.age,
      phoneNumber: p.phoneNumber,
      role: p.role,
      battingBowlingHand: p.battingBowlingHand,
      ranking: p.ranking,
    };
    const partner = p.partner;
    if (!partner?.name) {
      cells.push({ key: p._id, name: p.name, ...own, merged: false, rankText: rank(p.ranking) });
      continue;
    }
    if (cols > 1 && cells.length % cols === cols - 1) cells.push(null);
    const firstName = coupleMemberNames({ name: p.name, partner })?.first ?? p.mergedFrom?.name ?? p.name;
    cells.push({ key: p._id, name: firstName, ...own, merged: true, rankText: rank(p.ranking) });
    cells.push({
      key: `${p._id}:partner`,
      playerId: p._id,
      name: partner.name,
      photoUrl: partner.photoUrl,
      playerNumber: p.playerNumber,
      age: partner.age,
      phoneNumber: partner.phoneNumber,
      role: partner.role,
      battingBowlingHand: partner.battingBowlingHand,
      ranking: partner.ranking,
      merged: true,
      rankText: rank(partner.ranking),
    });
  }
  return cells;
}
