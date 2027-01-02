// The title sponsor pays the most and is shown larger than the rest
// everywhere sponsors appear: the registration form, the live auction header,
// the broadcast overlay and the PDFs. Organisers mark one by its type
// ("Title Sponsor", offered in Tournament settings, or any type with the word
// "title").

const TITLE_WORD = /\btitle\b/i;

export function isTitleSponsor(sponsor: { type?: string }): boolean {
  return TITLE_WORD.test(sponsor.type ?? "");
}

/** Title sponsors and the rest, each in the organiser's order. */
export function splitTitleSponsors<T extends { type?: string }>(sponsors: readonly T[]): { title: T[]; others: T[] } {
  const title: T[] = [];
  const others: T[] = [];
  for (const sponsor of sponsors) (isTitleSponsor(sponsor) ? title : others).push(sponsor);
  return { title, others };
}
