// convex/coupleEntries.ts - Couple tournaments: an entry's kind, its combined
// rank and the players PDF's order. Pure, shared by players:renumberInPdfOrder
// and the PDF (lib/playerPdfCards.ts) so the stored numbers and the PDF agree.

/** A couple that registered together, a couple merged from two solos (its partner has a name), or a solo. */
export type CoupleEntryKind = "couple" | "merged" | "solo";

export function coupleEntryKind(entry: { partner?: { name?: string } }): CoupleEntryKind {
  if (!entry.partner) return "solo";
  return entry.partner.name !== undefined ? "merged" : "couple";
}

/**
 * The entry's rank: a couple's is both members' ranks added up (8 + 8.5 =
 * 16.5), a solo's its own. Undefined when a member's rank is missing. It is
 * never stored: edit a member's rank to change it.
 */
export function coupleRank(entry: { ranking?: number; partner?: { ranking?: number } }): number | undefined {
  if (!entry.partner) return entry.ranking;
  if (entry.ranking === undefined || entry.partner.ranking === undefined) return undefined;
  return entry.ranking + entry.partner.ranking;
}

const KIND_ORDER: Record<CoupleEntryKind, number> = { couple: 0, merged: 1, solo: 2 };

/**
 * The players PDF's order in a couple tournament: registered couples, then
 * merged couples, then solos; each group by player number (unnumbered last),
 * ties in the given order.
 */
export function orderForCouplePdf<T extends { playerNumber?: number; partner?: { name?: string } }>(entries: readonly T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        KIND_ORDER[coupleEntryKind(a.entry)] - KIND_ORDER[coupleEntryKind(b.entry)] ||
        (a.entry.playerNumber ?? Infinity) - (b.entry.playerNumber ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ entry }) => entry);
}
