// lib/teamPhotoCards.ts
// Cards and pages for the team photos PDF (lib/generateTeamPhotosPdf.ts):
// only each player's name and photo, team by team.
import type { TeamSheetEntry } from "@/lib/teamSheetEntries";

export interface TeamPhotoCard {
  name: string;
  photoUrl?: string;
}

/**
 * One card per photo, in entry order. A couple that registered together
 * shares one photo, so it is one card with both names; a merged couple is a
 * card each. The captain's name ends in "(C)".
 */
export function teamPhotoCards(entries: readonly TeamSheetEntry[]): TeamPhotoCard[] {
  return entries.flatMap((entry) => {
    const people = entry.kind === "merged" ? entry.people : [{ ...entry.people[0], name: entry.title }];
    return people.map((person, i) => ({
      name: entry.isCaptain && i === 0 ? `${person.name} (C)` : person.name,
      photoUrl: person.photoUrl,
    }));
  });
}

export interface TeamPhotoPage<T, C> {
  team: T;
  cards: C[];
  /** This page's place among the team's own pages, from 1. */
  part: number;
  parts: number;
}

/** Every team starts on a new page, `perPage` cards to a page. Teams without cards are left out. */
export function teamPhotoPages<C, T extends { cards: readonly C[] }>(teams: readonly T[], perPage: number): TeamPhotoPage<T, C>[] {
  return teams.flatMap((team) => {
    const parts = Math.ceil(team.cards.length / perPage);
    return Array.from({ length: parts }, (_, i) => ({
      team,
      cards: team.cards.slice(i * perPage, (i + 1) * perPage),
      part: i + 1,
      parts,
    }));
  });
}
