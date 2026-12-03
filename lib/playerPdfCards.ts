// lib/playerPdfCards.ts
// The cards of the players PDF on Manage Players, in grid order. Every person
// gets a card with their own details: a couple merged from two solo players
// (players:mergeCouple: its partner has a name) becomes two cards side by
// side, with the couple's player number and a "merged" tag.
import { coupleMemberNames } from "@/lib/couple";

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
}

/**
 * Cards in grid order for a `cols`-wide grid; null is an empty cell, left so
 * a merged pair never starts in the last column and always shares a row.
 * Couples that registered together stay one card (no second name or photo).
 */
export function pdfPlayerCards(players: readonly PdfSourcePlayer[], cols: number): Array<PdfPlayerCard | null> {
  const cells: Array<PdfPlayerCard | null> = [];
  for (const p of players) {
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
      cells.push({ key: p._id, name: p.name, ...own, merged: false });
      continue;
    }
    if (cols > 1 && cells.length % cols === cols - 1) cells.push(null);
    const firstName = coupleMemberNames({ name: p.name, partner })?.first ?? p.mergedFrom?.name ?? p.name;
    cells.push({ key: p._id, name: firstName, ...own, merged: true });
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
    });
  }
  return cells;
}
