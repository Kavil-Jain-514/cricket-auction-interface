// convex/coupleEntries.ts - Couple tournaments: an entry's kind, its combined
// rank and the players PDF's order. Pure, shared by players:renumberInPdfOrder
// and the PDF (lib/playerPdfCards.ts) so the stored numbers and the PDF agree.

/** A couple that registered together, a couple merged from two solos (its partner has a name), or a solo. */
export type CoupleEntryKind = "couple" | "merged" | "solo";

/**
 * A couple merged from two solo players (players:mergeCouple). Its partner's
 * name is set only by merging (players:create and players:update refuse it
 * otherwise), so it is the marker viewers can see: `mergedFrom`, the server's
 * record of the merge, is stripped for them (toPublicPlayer).
 */
export function isMergedCouple<T extends { partner?: { name?: string } }>(
  entry: T,
): entry is T & { partner: NonNullable<T["partner"]> & { name: string } } {
  return entry.partner?.name !== undefined;
}

export function coupleEntryKind(entry: { partner?: { name?: string } }): CoupleEntryKind {
  if (!entry.partner) return "solo";
  return isMergedCouple(entry) ? "merged" : "couple";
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

/** Solo names listed in a message before "and N more". */
const MAX_NAMES = 5;

const nameList = (names: readonly string[]): string =>
  names.length > MAX_NAMES
    ? `${names.slice(0, MAX_NAMES).join(", ")} and ${names.length - MAX_NAMES} more`
    : names.join(", ");

/**
 * What to do about the solos a couple auction can't take (see
 * auctionLifecycle:loadUnmergedSolos); null when there are none. One solo has
 * nobody to merge with, and an unsold one must be pending again to merge.
 */
export function unmergedSolosMessage(solos: ReadonlyArray<{ name: string; auctionStatus: string }>): string | null {
  if (solos.length === 0) return null;
  const names = nameList(solos.map((p) => p.name));
  if (solos.length === 1) {
    return `1 player isn't in a couple yet: ${names}. Edit them to add their partner's details, or remove them.`;
  }
  const unsold = solos.filter((p) => p.auctionStatus === "unsold").map((p) => p.name);
  const setPending = unsold.length > 0 ? ` To merge ${nameList(unsold)}, set them back to pending in Manage Players.` : "";
  return `${solos.length} players aren't in a couple yet: ${names}. Merge them first.${setPending}`;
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
