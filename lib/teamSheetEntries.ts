// lib/teamSheetEntries.ts
// Entries for the team sheet PDF (lib/generateTeamSheetPdf.ts): every player
// on the team, captain included, with photo, mobile, age, T-shirt size and
// jersey number. In couple tournaments:
// - a couple that registered together is one entry with the couple photo and
//   each member's details (labelled Male / Female, as they registered);
// - a couple merged from two solo players (players:mergeCouple, its partner
//   has a name) is one entry with two people, each with their own photo.
import { coupleMemberGenders, coupleMemberNames } from "@/lib/couple";
import { isMergedCouple } from "@/convex/coupleEntries";

/** The player fields the sheet reads (players:listByTournament; phones for staff only). */
export interface SheetSourcePlayer {
  _id: string;
  name: string;
  photoUrl?: string;
  age?: number;
  phoneNumber?: string;
  tshirtSize?: string;
  jerseyNumber?: number;
  soldPrice?: number;
  teamId?: string;
  gender?: "male" | "female";
  partner?: {
    name?: string;
    photoUrl?: string;
    gender?: "male" | "female";
    age?: number;
    phoneNumber?: string;
    tshirtSize?: string;
    jerseyNumber?: number;
  };
  /** The kept player's own name, when a merged couple was renamed (staff view). */
  mergedFrom?: { name: string };
}

/** The team's captain fields (a teams doc). */
export interface SheetSourceTeam {
  _id: string;
  captainPlayerId?: string;
  captainName?: string;
  captainPhotoUrl?: string;
  captainAge?: number;
}

export interface SheetPerson {
  /** Present on a person with a photo box; unique, the image cache key. */
  photoKey?: string;
  photoUrl?: string;
  /** The person's name, or a registered couple member's label ("Male"). */
  name: string;
  phoneNumber?: string;
  age?: number;
  tshirtSize?: string;
  jerseyNumber?: number;
}

export interface TeamSheetEntry {
  key: string;
  /** single: one person. couple: registered together, one (couple) photo. merged: two photos. */
  kind: "single" | "couple" | "merged";
  /** The player row's name (a couple's names both). */
  title: string;
  isCaptain: boolean;
  soldPrice?: number;
  /** One, or a couple's two members. */
  people: SheetPerson[];
}

function details(p: { age?: number; phoneNumber?: string; tshirtSize?: string; jerseyNumber?: number }) {
  return { phoneNumber: p.phoneNumber, age: p.age, tshirtSize: p.tshirtSize, jerseyNumber: p.jerseyNumber };
}

function toEntry(p: SheetSourcePlayer, isCaptain: boolean, couple: boolean): TeamSheetEntry {
  const base = { key: p._id, title: p.name, isCaptain, soldPrice: p.soldPrice };
  const partner = couple ? p.partner : undefined;
  if (!partner) {
    return { ...base, kind: "single", people: [{ photoKey: p._id, photoUrl: p.photoUrl, name: p.name, ...details(p) }] };
  }
  const entry = { partner };
  if (isMergedCouple(entry)) {
    const merged = entry.partner;
    const first = coupleMemberNames({ name: p.name, partner: merged })?.first ?? p.mergedFrom?.name ?? p.name;
    return {
      ...base,
      kind: "merged",
      people: [
        { photoKey: p._id, photoUrl: p.photoUrl, name: first, ...details(p) },
        { photoKey: `${p._id}:partner`, photoUrl: merged.photoUrl, name: merged.name, ...details(merged) },
      ],
    };
  }
  const genders = coupleMemberGenders(p);
  return {
    ...base,
    kind: "couple",
    people: [
      { photoKey: p._id, photoUrl: p.photoUrl, name: genders.first || "Player 1", ...details(p) },
      { name: genders.second || "Player 2", ...details(partner) },
    ],
  };
}

/**
 * The team's players and captain, captain first and then by sold price
 * (highest first), as the squad PDF orders them. A captain picked from the
 * players is added when not sold to the team; one entered by hand exists only
 * as the team's captain* fields. `couple`: couple tournaments (see above).
 */
export function buildTeamSheetEntries(
  team: SheetSourceTeam,
  players: readonly SheetSourcePlayer[],
  opts: { couple?: boolean } = {},
): TeamSheetEntry[] {
  const couple = opts.couple === true;
  const entries = players
    .filter((p) => p.teamId === team._id)
    .map((p) => toEntry(p, p._id === team.captainPlayerId, couple));

  if (!entries.some((e) => e.isCaptain)) {
    const picked = team.captainPlayerId ? players.find((p) => p._id === team.captainPlayerId) : undefined;
    const handName = team.captainName?.trim();
    if (picked) {
      entries.push(toEntry(picked, true, couple));
    } else if (!team.captainPlayerId && handName) {
      entries.push({
        key: "captain",
        kind: "single",
        title: handName,
        isCaptain: true,
        people: [{ photoKey: "captain", photoUrl: team.captainPhotoUrl, name: handName, age: team.captainAge }],
      });
    }
  }

  return entries.sort((a, b) => {
    if (a.isCaptain !== b.isCaptain) return a.isCaptain ? -1 : 1;
    return (b.soldPrice ?? 0) - (a.soldPrice ?? 0);
  });
}

/** One card of the sheet's grid: a person (one cell) or a registered couple (the whole row). */
export type TeamSheetCell =
  | { entry: TeamSheetEntry; span: 1; person: SheetPerson; personIndex: number }
  | { entry: TeamSheetEntry; span: "full" };

/**
 * The cards in rows of a `cols`-wide grid (2 or 3), in entry order. A solo
 * player is one card; a merged couple's two cards always share a row (a row
 * without room for both is closed first); a couple that registered together
 * is one full-width card. A row closed early keeps its empty cells.
 */
export function teamSheetRows(entries: readonly TeamSheetEntry[], cols: number): TeamSheetCell[][] {
  const rows: TeamSheetCell[][] = [];
  let open: TeamSheetCell[] = [];
  const closeOpen = () => {
    if (open.length > 0) rows.push(open);
    open = [];
  };
  const add = (cells: TeamSheetCell[]) => {
    if (open.length + cells.length > cols) closeOpen();
    open.push(...cells);
    if (open.length === cols) closeOpen();
  };
  for (const entry of entries) {
    if (entry.kind === "couple") {
      closeOpen();
      rows.push([{ entry, span: "full" }]);
    } else {
      add(entry.people.map((person, personIndex) => ({ entry, span: 1 as const, person, personIndex })));
    }
  }
  closeOpen();
  return rows;
}
