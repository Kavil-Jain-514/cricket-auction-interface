// lib/captainPdfEntries.ts
// The "Captains only" players PDF: one entry per team that has a captain, by
// team name, with the team's details. A captain chosen from the tournament's
// players (captainPlayerId) uses that player's current details; one typed in
// by hand (or whose player was deleted) uses the team's captain fields.
import { entryRankText, type PdfSourcePlayer } from "@/lib/playerPdfCards";

export type CaptainSourcePlayer = PdfSourcePlayer;

/** The team fields the PDF reads (teams:listByTournament). */
export interface CaptainSourceTeam {
  _id: string;
  name: string;
  ownerName: string;
  sponsorName?: string;
  logoUrl?: string;
  colorPrimary: string;
  captainPlayerId?: string;
  captainName?: string;
  captainPhotoUrl?: string;
  captainAge?: number;
  captainRole?: "Batter" | "Bowler" | "All-Rounder";
  captainHand?: "Right" | "Left";
}

export interface CaptainPdfEntry {
  /** The team id: the image cache key. */
  key: string;
  team: { name: string; ownerName: string; sponsorName?: string; logoUrl?: string; colorPrimary: string };
  captain: {
    name: string;
    photoUrl?: string;
    playerNumber?: number;
    age?: number;
    phoneNumber?: string;
    role: string | string[];
    battingBowlingHand: string;
    /** Couple tournaments only (entryRankText). */
    rankText?: string;
  };
}

export function captainPdfEntries(
  teams: readonly CaptainSourceTeam[],
  players: readonly CaptainSourcePlayer[],
  opts: { couple?: boolean } = {},
): CaptainPdfEntry[] {
  const playerById = new Map(players.map((p) => [p._id, p]));
  const entries: CaptainPdfEntry[] = [];
  for (const t of teams) {
    const linked = t.captainPlayerId ? playerById.get(t.captainPlayerId) : undefined;
    const name = linked?.name ?? t.captainName?.trim();
    if (!name) continue;
    const captain: CaptainPdfEntry["captain"] = linked
      ? {
          name,
          photoUrl: linked.photoUrl,
          playerNumber: linked.playerNumber,
          age: linked.age,
          phoneNumber: linked.phoneNumber,
          role: linked.role,
          battingBowlingHand: linked.battingBowlingHand,
          rankText: opts.couple ? entryRankText(linked) : undefined,
        }
      : {
          name,
          photoUrl: t.captainPhotoUrl,
          playerNumber: undefined,
          age: t.captainAge,
          phoneNumber: undefined,
          role: t.captainRole ? [t.captainRole] : [],
          battingBowlingHand: t.captainHand ? `${t.captainHand}-handed` : "",
          rankText: undefined,
        };
    entries.push({
      key: t._id,
      team: { name: t.name, ownerName: t.ownerName, sponsorName: t.sponsorName, logoUrl: t.logoUrl, colorPrimary: t.colorPrimary },
      captain,
    });
  }
  return entries.sort((a, b) => a.team.name.localeCompare(b.team.name));
}
