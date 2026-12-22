// lib/playerPdfCards.ts
// The cards of the players PDF on Manage Players, in grid order. Every person
// gets a card with their own details: a couple merged from two solo players
// (players:mergeCouple: its partner has a name) becomes two cards side by
// side, with the couple's player number and a "merged" tag.
// Couple tournaments: two cells a row, registered couples first, then merged
// couples (a row each), then solos; every card gives each member's own rank
// and the couple's combined rank (coupleRank).
import { coupleMemberGenders, coupleMemberNames } from "@/lib/couple";
import { coupleEntryKind, coupleRank, isMergedCouple, orderForCouplePdf } from "@/convex/coupleEntries";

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
  gender?: "male" | "female";
  partner?: {
    name?: string;
    gender?: "male" | "female";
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
  /** Couple tournaments: "Male 8 + Female 8.5 = Couple rank 16.5", "Rank 8  |  Couple rank 17" (merged), "Rank 9" (solo). */
  rankText?: string;
}

/**
 * A couple tournament entry's ranks in one line: a registered couple's
 * "Male 8 + Female 8.5 = Couple rank 16.5", a merged couple's
 * "Ravi 8 + Arjun 9 = Couple rank 17", a solo's "Rank 9". Members without a
 * rank are left out; undefined when there is no rank at all.
 */
export function entryRankText(entry: Pick<PdfSourcePlayer, "name" | "ranking" | "gender" | "partner">): string | undefined {
  const partner = entry.partner;
  if (!partner) return entry.ranking !== undefined ? `Rank ${entry.ranking}` : undefined;
  const merged = isMergedCouple({ partner });
  const genders = coupleMemberGenders(entry);
  const names = merged ? coupleMemberNames({ name: entry.name, partner }) : null;
  const label = (which: "first" | "second") =>
    (names?.[which] || genders[which] || (which === "first" ? "Player 1" : "Player 2")).trim();
  const members = [
    entry.ranking !== undefined ? `${label("first")} ${entry.ranking}` : undefined,
    partner.ranking !== undefined ? `${label("second")} ${partner.ranking}` : undefined,
  ].filter(Boolean);
  const total = coupleRank(entry);
  if (members.length === 0) return undefined;
  return total !== undefined ? `${members.join(" + ")} = Couple rank ${total}` : members.join("  |  ");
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
      if (kind !== "merged") return entryRankText(p);
      const coupleText = total !== undefined ? `Couple rank ${total}` : undefined;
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
