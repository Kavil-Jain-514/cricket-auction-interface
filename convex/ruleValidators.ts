// convex/ruleValidators.ts
// Argument/schema validators for the auction-rule settings, shared by
// schema.ts and the tournaments mutations so the two can't drift.
import { v } from "convex/values";

export const categoryValidator = v.object({
  id: v.string(),
  name: v.string(),
  basePrice: v.number(),
  order: v.number(),
  colour: v.string(),
});

export const incrementSlabValidator = v.object({
  fromAmount: v.number(),
  increment: v.number(),
});

export const presentationOrderValidator = v.optional(
  v.union(v.literal("random"), v.literal("by_category")),
);

export const squadRuleValidator = v.object({
  id: v.string(),
  categoryId: v.optional(v.string()),
  role: v.optional(v.string()),
  min: v.optional(v.number()),
  max: v.optional(v.number()),
});

export const sponsorValidator = v.object({
  name: v.string(),
  // e.g. "Title Sponsor"; shown above the logo on the registration form.
  type: v.optional(v.string()),
  logoUrl: v.optional(v.string()),
});

export const planTierValidator = v.union(
  v.literal("free"),
  v.literal("club"),
  v.literal("league"),
  v.literal("pro"),
);

export const planValidator = v.object({
  tier: planTierValidator,
  maxTeams: v.number(),
  maxPlayers: v.number(),
  paidAt: v.optional(v.number()),
  // Razorpay payment id (or "manual: <reason>" for a super-admin grant).
  paymentRef: v.optional(v.string()),
});

// Couple tournaments (settings.format "couple"). Absent = "standard".
export const tournamentFormatValidator = v.optional(v.union(v.literal("standard"), v.literal("couple")));

export const tshirtSizeValidator = v.union(
  v.literal("XS"),
  v.literal("S"),
  v.literal("M"),
  v.literal("L"),
  v.literal("XL"),
  v.literal("XXL"),
  v.literal("3XL"),
  v.literal("4XL"),
);

/** Solo entries in a couple tournament only. */
export const genderValidator = v.optional(v.union(v.literal("male"), v.literal("female")));

/**
 * The second member of a couple entry (the female, for a couple that
 * registered together). The first member is the row's own fields, so the
 * auction treats a couple as one player.
 */
export const partnerValidator = v.object({
  // Normalised 10 digits, private like the row's own phone. Always present on
  // stored entries (validateEntryFormat requires it); optional so the public
  // projection without it (toPublicPlayer) still has the document's type.
  phoneNumber: v.optional(v.string()),
  age: v.optional(v.number()),
  role: v.array(v.string()), // one type, or empty when the organiser made role optional
  battingBowlingHand: v.union(v.literal("Right-handed"), v.literal("Left-handed")),
  tshirtSize: v.optional(tshirtSizeValidator),
  jerseyNumber: v.optional(v.number()),
  ranking: v.optional(v.number()),
  // Set when two solo players were merged (players:mergeCouple): the partner's
  // own name and photo, and its gender when both players have one (the row
  // then keeps its own gender too, so a merged couple may be any pair).
  // Entries registered as a couple have none of these: the row's name names
  // both, and they are male and female.
  name: v.optional(v.string()),
  photoUrl: v.optional(v.string()),
  gender: genderValidator,
});

/**
 * A couple made by merging two solo players (players:mergeCouple): what
 * players:splitCouple needs to put both back. `name` is the kept row's own
 * name before the merge; `partnerPlayer` is the other player's whole row
 * (pending, so never sold), with its id and the registration it was approved
 * from. Holds a phone number: toPublicPlayer strips it.
 */
export const mergedFromValidator = v.object({
  name: v.string(),
  // The kept row's own gender before the merge (the couple drops it when the
  // other player has none).
  gender: genderValidator,
  mergedAt: v.number(),
  partnerPlayer: v.object({
    playerId: v.id("players"),
    originalId: v.optional(v.id("players")), // see players.originalId
    registrationId: v.optional(v.id("registrations")),
    name: v.string(),
    phoneNumber: v.optional(v.string()),
    age: v.optional(v.number()),
    photoUrl: v.optional(v.string()),
    role: v.union(v.string(), v.array(v.string())),
    battingBowlingHand: v.union(
      v.literal("Right-handed"),
      v.literal("Left-handed"),
      v.literal("Right"),
      v.literal("Left"),
    ),
    tshirtSize: v.optional(tshirtSizeValidator),
    jerseyNumber: v.optional(v.number()),
    jerseyName: v.optional(v.string()),
    consentWhatsApp: v.optional(v.boolean()),
    gender: genderValidator,
    ranking: v.optional(v.number()),
    playerNumber: v.optional(v.number()),
    basePrice: v.optional(v.number()),
    categoryId: v.optional(v.string()),
    stats: v.optional(
      v.object({
        matches: v.optional(v.number()),
        runs: v.optional(v.number()),
        wickets: v.optional(v.number()),
        average: v.optional(v.number()),
      }),
    ),
    createdAt: v.number(),
  }),
});
