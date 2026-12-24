// The batting / bowling hand on the public registration form: the registrant
// must choose one (nothing is pre-selected). The server requires it too
// (registrations:submit's validator); this only says so before submitting.

export const HAND_OPTIONS = ["Right-handed", "Left-handed"] as const;
export type Hand = (typeof HAND_OPTIONS)[number];
/** A hand as a form holds it: '' until the registrant chooses. */
export type HandChoice = "" | Hand;

/**
 * What to tell the registrant when an entry has no hand yet: the first one
 * missing (`who` names a couple member), or null when every entry has one.
 */
export function missingHandMessage(entries: ReadonlyArray<{ who?: string; hand: HandChoice }>): string | null {
  const missing = entries.find((e) => !e.hand);
  if (!missing) return null;
  return missing.who ? `Choose ${missing.who}'s batting / bowling hand` : "Choose your batting / bowling hand";
}

/**
 * The chosen hand, for submitting. Call it only after missingHandMessage
 * passed: a blank must never quietly become a default.
 */
export function chosenHand(hand: HandChoice): Hand {
  if (!hand) throw new Error("No batting / bowling hand chosen");
  return hand;
}
