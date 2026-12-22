// lib/couple.ts
// Couple tournaments (settings.format "couple"): labels and export cells
// shared by the forms, CoupleDetails and the workbook / PDF exports, so they
// all describe a couple the same way. Standard tournaments never call these.
import type { Partner } from '@/convex/validation';
import { isMergedCouple } from '@/convex/coupleEntries';

export type TournamentFormat = 'standard' | 'couple';

export const isCoupleFormat = (format: string | undefined): boolean => format === 'couple';

/** The one type a couple member picks, as the form names them. */
export const COUPLE_TYPE_OPTIONS = [
  { value: 'All-Rounder', label: 'Allrounder' },
  { value: 'Batter', label: 'Bat' },
  { value: 'Bowler', label: 'Bowl' },
] as const;

/** "Allrounder" / "Bat" / "Bowl" for a member's role ("" when none). */
export function coupleTypeLabel(role: string | string[] | undefined): string {
  const roles = Array.isArray(role) ? role : role ? [role] : [];
  return roles.map((r) => COUPLE_TYPE_OPTIONS.find((o) => o.value === r)?.label ?? r).join(', ');
}

export const GENDER_LABEL = { male: 'Male', female: 'Female' } as const;

/** The couple-format fields of a registration or player. */
export interface CoupleFields {
  gender?: 'male' | 'female';
  ranking?: number;
  partner?: Partner;
}

/**
 * A merged couple's member names ("Ravi & Arjun" with partner "Arjun" gives
 * Ravi / Arjun); null for a couple that registered together, or one renamed
 * since the merge.
 */
export function coupleMemberNames(entry: { name: string; partner?: { name?: string } }): { first: string; second: string } | null {
  const second = entry.partner?.name;
  const suffix = ` & ${second}`;
  if (!second || !entry.name.endsWith(suffix) || entry.name.length === suffix.length) return null;
  return { first: entry.name.slice(0, -suffix.length), second };
}

/**
 * Each member's gender label. A couple that registered together records no
 * genders and is Male / Female. A merged couple (its partner has a name)
 * records both when known (any pair), else neither: then '' (none made up).
 */
export function coupleMemberGenders(entry: {
  gender?: 'male' | 'female';
  partner?: { gender?: 'male' | 'female'; name?: string };
}): { first: string; second: string } {
  const merged = isMergedCouple(entry);
  return {
    first: entry.gender ? GENDER_LABEL[entry.gender] : merged ? '' : GENDER_LABEL.male,
    second: entry.partner?.gender ? GENDER_LABEL[entry.partner.gender] : merged ? '' : GENDER_LABEL.female,
  };
}

/** "Couple" for a couple entry, else the solo entry's gender. */
export function entryKind(entry: CoupleFields): string {
  if (entry.partner) return 'Couple';
  return entry.gender ? GENDER_LABEL[entry.gender] : '';
}

/**
 * Extra export columns in couple tournaments; the second member's phone only
 * where phones are shown. Registrations are always Male + Female; players may
 * be merged couples of any pair, so their exports say Partner.
 */
export function coupleColumns(withPhone: boolean, member: 'Female' | 'Partner' = 'Female'): string[] {
  return [
    'Entry',
    'Ranking',
    ...(withPhone ? [`${member} mobile`] : []),
    `${member} age`,
    `${member} type`,
    `${member} hand`,
    `${member} jersey no.`,
    `${member} jersey size`,
    `${member} ranking`,
  ];
}

/** Cells for coupleColumns(withPhone), in the same order. */
export function coupleCells(entry: CoupleFields, withPhone: boolean): Array<string | number> {
  const p = entry.partner;
  return [
    entryKind(entry),
    entry.ranking ?? '',
    ...(withPhone ? [p?.phoneNumber ?? ''] : []),
    p?.age ?? '',
    p ? coupleTypeLabel(p.role) : '',
    p?.battingBowlingHand ?? '',
    p?.jerseyNumber ?? '',
    p?.tshirtSize ?? '',
    p?.ranking ?? '',
  ];
}
