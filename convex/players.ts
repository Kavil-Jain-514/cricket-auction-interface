import { ConvexError, v } from "convex/values";
import { mutation, MutationCtx, query } from "./_generated/server";
import {
  isTournamentStaff,
  logAdminAction,
  OWNER_ONLY,
  requireTournamentRole,
} from "./auth";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { normalizePhone, partnerLabel, validateEntryFormat, validatePlayerFields, type Partner } from "./validation";
import { genderValidator, partnerValidator } from "./ruleValidators";
import { toPublicPlayer } from "./projections";
import { captainIdsOf, categoryFor, effectiveBasePrice } from "./bidRules";
import { assertPlayerCapacity } from "./plans";
import { orderForCouplePdf } from "./coupleEntries";
import { isAllowedPlayerPhoto } from "./uploads";
import type { Doc, Id } from "./_generated/dataModel";

// Shared validator for T-shirt size — reused across create, bulkImport, and update
const tshirtSizeValidator = v.optional(
  v.union(
    v.literal("XS"),
    v.literal("S"),
    v.literal("M"),
    v.literal("L"),
    v.literal("XL"),
    v.literal("XXL"),
    v.literal("3XL"),
    v.literal("4XL"),
  ),
);

/** Error message when `categoryId` isn't one of the tournament's categories. */
function unknownCategoryError(
  categoryId: string | undefined,
  tournament: Doc<"tournaments">,
): string | null {
  if (categoryId === undefined) return null;
  return categoryFor(categoryId, tournament.settings.categories)
    ? null
    : "Unknown category — add it in Tournament Settings first";
}

/**
 * A partner photo that is new (not the one already stored) must be one of
 * ours or a Drive link, like any player photo. Merges copy the partner's
 * stored photo, which stays editable even if it predates the check.
 */
function partnerPhotoError(next: Partner | undefined, stored: Partner | undefined): string | null {
  const url = next?.photoUrl;
  if (!next || !url || url === stored?.photoUrl || isAllowedPlayerPhoto(url)) return null;
  return `${partnerLabel(next)}: Upload the photo with the photo button, or link a Google Drive image`;
}

/** Fields a new player is created with (players:create, registration approval). */
export type NewPlayerFields = {
  name: string;
  age?: number; // required by players:create; optional from a registration
  photoUrl?: string;
  role: string[];
  battingBowlingHand: "Right-handed" | "Left-handed";
  basePrice?: number;
  categoryId?: string;
  jerseyNumber?: number;
  jerseyName?: string;
  phoneNumber?: string;
  tshirtSize?: Doc<"players">["tshirtSize"];
  consentWhatsApp?: boolean;
  // Couple tournaments only (validateEntryFormat).
  gender?: "male" | "female";
  ranking?: number;
  partner?: Partner;
};

/**
 * Validate and insert one pending player with the next player number: the
 * shared rules (convex/validation.ts), a known category and the plan's player
 * limit. Callers check access, resync counts and write the audit row.
 */
export async function insertValidatedPlayer(
  ctx: MutationCtx,
  tournament: Doc<"tournaments">,
  fields: NewPlayerFields,
  /**
   * The roster's size and next player number when the caller already has
   * them (bulk approval inserts many in one transaction and keeps these
   * itself), so the players table isn't re-read per insert (PERF-003).
   */
  roster?: { count: number; nextPlayerNumber: number },
): Promise<Id<"players">> {
  const { errors, phoneNumber } = validatePlayerFields(fields, tournament.settings.basePurse);
  if (errors.length > 0) throw new ConvexError(errors[0].message);
  const categoryError = unknownCategoryError(fields.categoryId, tournament);
  if (categoryError) throw new ConvexError(categoryError);
  const photoError = partnerPhotoError(fields.partner, undefined);
  if (photoError) throw new ConvexError(photoError);
  const format = validateEntryFormat(tournament, fields);
  if (!format.ok) throw new ConvexError(format.error);

  const { count, nextPlayerNumber } = roster ?? (await rosterNumbers(ctx, tournament._id));
  assertPlayerCapacity(tournament, count, 1);

  return await ctx.db.insert("players", {
    tournamentId: tournament._id,
    name: fields.name,
    phoneNumber,
    age: fields.age,
    photoUrl: fields.photoUrl,
    role: fields.role,
    battingBowlingHand: fields.battingBowlingHand,
    basePrice: fields.basePrice,
    categoryId: fields.categoryId,
    jerseyNumber: fields.jerseyNumber,
    jerseyName: fields.jerseyName,
    playerNumber: nextPlayerNumber,
    tshirtSize: fields.tshirtSize,
    consentWhatsApp: fields.consentWhatsApp,
    gender: fields.gender,
    ranking: fields.ranking,
    partner: format.partner,
    auctionStatus: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

/** How many players a tournament has and the next player number. */
export async function rosterNumbers(
  ctx: MutationCtx,
  tournamentId: Id<"tournaments">,
): Promise<{ count: number; nextPlayerNumber: number }> {
  const players = await ctx.db
    .query("players")
    .withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId))
    .collect();
  return {
    count: players.length,
    nextPlayerNumber: players.reduce((max, p) => Math.max(max, p.playerNumber || 0), 0) + 1,
  };
}

/** Create a single player for a tournament. Auto-assigns the next sequential playerNumber. */
export const create = mutation({
  args: {
    tournamentId: v.id("tournaments"),
    name: v.string(),
    age: v.number(),
    photoUrl: v.optional(v.string()),
    role: v.array(v.string()),
    battingBowlingHand: v.union(
      v.literal("Right-handed"),
      v.literal("Left-handed"),
    ),
    basePrice: v.optional(v.number()),
    categoryId: v.optional(v.string()),
    jerseyNumber: v.optional(v.number()),
    jerseyName: v.optional(v.string()),
    phoneNumber: v.optional(v.string()),
    tshirtSize: tshirtSizeValidator,
    gender: genderValidator,
    ranking: v.optional(v.number()),
    partner: v.optional(partnerValidator),
  },
  handler: async (ctx, args) => {
    // Verify tournament exists
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) {
      throw new ConvexError("Tournament not found");
    }
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const playerId = await insertValidatedPlayer(ctx, tournament, args);

    // New pending player — refresh denormalized counts / min pending base price.
    await syncTournamentAuctionCounts(ctx, args.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "create_player",
      targetType: "player",
      targetId: playerId,
      newData: { name: args.name, basePrice: args.basePrice },
      tournamentId: args.tournamentId,
    });

    return playerId;
  },
});

/**
 * Bulk-import multiple players from a parsed Excel sheet.
 * Every row is validated first (field rules + duplicates of an existing or
 * earlier row by name + phone). If any row fails, nothing is inserted and the
 * row errors are returned so the UI can list them.
 * Player numbers continue from the current max to avoid conflicts.
 */
export const bulkImport = mutation({
  args: {
    tournamentId: v.id("tournaments"),
    players: v.array(
      v.object({
        name: v.string(),
        age: v.number(),
        role: v.array(v.string()),
        battingBowlingHand: v.union(
          v.literal("Right-handed"),
          v.literal("Left-handed"),
        ),
        phoneNumber: v.optional(v.string()),
        photoUrl: v.optional(v.string()),
        basePrice: v.optional(v.number()),
        categoryId: v.optional(v.string()),
        jerseyNumber: v.optional(v.number()),
        jerseyName: v.optional(v.string()),
        tshirtSize: tshirtSizeValidator,
      }),
    ),
  },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const now = Date.now();

    // Get the current max player number for this tournament
    const existingPlayers = await ctx.db
      .query("players")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .collect();

    // Duplicate key: same name (case-insensitive) + same normalised phone.
    const duplicateKey = (name: string, phone: string | undefined) =>
      `${name.trim().toLowerCase()}|${phone ?? ""}`;
    const seen = new Set(
      existingPlayers.map((p) => {
        // Legacy rows may hold an un-normalised phone; compare on digits.
        const phone = normalizePhone(p.phoneNumber);
        return duplicateKey(p.name, phone.ok ? phone.phone : p.phoneNumber);
      }),
    );

    const errors: { row: number; field: string; message: string }[] = [];
    const rows = args.players.map((player, row) => {
      const result = validatePlayerFields(
        player,
        tournament.settings.basePurse,
      );
      errors.push(...result.errors.map((e) => ({ row, ...e })));
      const categoryError = unknownCategoryError(player.categoryId, tournament);
      if (categoryError) {
        errors.push({ row, field: "categoryId", message: categoryError });
      }

      const key = duplicateKey(player.name, result.phoneNumber);
      if (seen.has(key)) {
        errors.push({
          row,
          field: "name",
          message: `Duplicate player "${player.name.trim()}" (same name and phone)`,
        });
      }
      seen.add(key);

      return { ...player, phoneNumber: result.phoneNumber };
    });

    if (errors.length > 0) {
      return { success: false as const, errors };
    }
    // All or nothing: a batch that would overflow the plan imports nobody.
    assertPlayerCapacity(tournament, existingPlayers.length, rows.length);

    const maxPlayerNumber = existingPlayers.reduce((max, player) => {
      return Math.max(max, player.playerNumber || 0);
    }, 0);

    // Batch insert all players with incrementing player numbers
    const insertPromises = rows.map((player, index) =>
      ctx.db.insert("players", {
        tournamentId: args.tournamentId,
        name: player.name,
        phoneNumber: player.phoneNumber,
        age: player.age,
        photoUrl: player.photoUrl,
        role: player.role,
        battingBowlingHand: player.battingBowlingHand,
        basePrice: player.basePrice,
        categoryId: player.categoryId,
        jerseyNumber: player.jerseyNumber,
        jerseyName: player.jerseyName,
        playerNumber: maxPlayerNumber + index + 1,
        tshirtSize: player.tshirtSize,
        auctionStatus: "pending",
        createdAt: now,
        updatedAt: now,
      }),
    );

    const playerIds = await Promise.all(insertPromises);

    // Bulk pending insert — refresh denormalized counts once for the batch.
    await syncTournamentAuctionCounts(ctx, args.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "bulk_import_players",
      targetType: "tournament",
      targetId: args.tournamentId,
      newData: { count: playerIds.length },
      tournamentId: args.tournamentId,
    });

    return { success: true as const, count: playerIds.length, ids: playerIds };
  },
});

/**
 * List players for a tournament with optional status filter.
 * Uses the compound `by_tournament_status` index when filtering to avoid a full scan.
 * Phone numbers (PII) are stripped for non-admin viewers.
 */
export const listByTournament = query({
  args: {
    tournamentId: v.id("tournaments"),
    status: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("sold"),
        v.literal("unsold"),
        v.literal("in_auction"),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) return [];

    // Phone numbers (PII) are for this tournament's staff (or a super-admin).
    const isAdminUser = await isTournamentStaff(ctx, args.tournamentId);

    // Deactivated tournaments are hidden from everyone but its staff.
    if (tournament.isActive === false && !isAdminUser) return [];

    // Use the compound index when filtering by status to avoid a full-collection scan.
    const players = args.status
      ? await ctx.db
          .query("players")
          .withIndex("by_tournament_status", (q) =>
            q
              .eq("tournamentId", args.tournamentId)
              .eq("auctionStatus", args.status!),
          )
          .collect()
      : await ctx.db
          .query("players")
          .withIndex("by_tournament", (q) =>
            q.eq("tournamentId", args.tournamentId),
          )
          .collect();

    // Map players to resolve basePrice (player → category → tournament) and
    // strip PII for non-admins. basePriceOverride is the player's own price,
    // so edit forms don't pin the inherited value as an override.
    return players.map((p) => {
      const basePrice = effectiveBasePrice(p, tournament.settings);
      const basePriceOverride = p.basePrice;
      if (isAdminUser) {
        return { ...p, basePrice, basePriceOverride };
      }
      // Strip phone numbers (the partner's too) for non-admin viewers
      return { ...toPublicPlayer(p), basePrice, basePriceOverride };
    });
  },
});

/** Update player fields. Blocked for sold or in-auction players. */
export const update = mutation({
  args: {
    id: v.id("players"),
    name: v.optional(v.string()),
    phoneNumber: v.optional(v.string()),
    age: v.optional(v.number()),
    photoUrl: v.optional(v.string()),
    role: v.optional(v.array(v.string())),
    battingBowlingHand: v.optional(
      v.union(v.literal("Right-handed"), v.literal("Left-handed")),
    ),
    // null clears the override, so the category / tournament price applies.
    basePrice: v.optional(v.union(v.number(), v.null())),
    // null removes the player from their category.
    categoryId: v.optional(v.union(v.string(), v.null())),
    jerseyNumber: v.optional(v.number()),
    jerseyName: v.optional(v.string()),
    tshirtSize: tshirtSizeValidator,
    // Couple tournaments only. null removes the partner (a solo entry then
    // needs a gender; refused for a merged couple, see splitCouple) or the gender.
    gender: v.optional(v.union(v.literal("male"), v.literal("female"), v.null())),
    ranking: v.optional(v.number()),
    partner: v.optional(v.union(partnerValidator, v.null())),
  },
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.id);
    if (!player) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, player.tournamentId, OWNER_ONLY);

    // Check if player is already sold
    if (player.auctionStatus === "sold") {
      throw new ConvexError("Cannot edit sold player");
    }

    // Check if auction is active for this player
    if (player.auctionStatus === "in_auction") {
      throw new ConvexError("Cannot edit player currently in auction");
    }

    // The second player of a merged couple exists only on this row, so removing
    // the partner here would lose them. splitCouple gives them their row back.
    if (args.partner === null && player.mergedFrom) {
      throw new ConvexError(
        "This couple was merged from two players. To make them solo again, use Split on the couple's card: both players are kept.",
      );
    }

    const tournament = await ctx.db.get(player.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    // Validation (shared with create — convex/validation.ts)
    const { errors, phoneNumber } = validatePlayerFields(
      {
        ...args,
        basePrice: args.basePrice ?? undefined,
        // An unchanged photo isn't re-checked: older records stay editable.
        photoUrl: args.photoUrl === player.photoUrl ? undefined : args.photoUrl,
      },
      tournament.settings.basePurse,
    );
    if (errors.length > 0) throw new ConvexError(errors[0].message);
    const categoryError = unknownCategoryError(
      args.categoryId ?? undefined,
      tournament,
    );
    if (categoryError) throw new ConvexError(categoryError);

    // The entry as it will be, so a partial change can't leave it invalid.
    // Checked only when it touches the format fields: unrelated edits keep
    // working on rows from before (e.g. a CSV import).
    let partner: Partner | undefined = undefined;
    // A merged couple's partner name, photo and gender aren't on the edit form: keep them.
    const partnerIn =
      args.partner && player.partner
        ? { name: player.partner.name, photoUrl: player.partner.photoUrl, gender: player.partner.gender, ...args.partner }
        : args.partner;
    const photoError = partnerPhotoError(partnerIn ?? undefined, player.partner);
    if (photoError) throw new ConvexError(photoError);
    const touchesFormat = args.gender !== undefined || args.ranking !== undefined || args.partner !== undefined;
    if (touchesFormat) {
      const pick = <T,>(next: T | null | undefined, stored: T | undefined) => (next === undefined ? stored : (next ?? undefined));
      const role = args.role ?? player.role;
      const format = validateEntryFormat(tournament, {
        gender: pick(args.gender, player.gender),
        ranking: args.ranking ?? player.ranking,
        partner: pick(partnerIn, player.partner),
        role: Array.isArray(role) ? role : [role],
        phoneNumber: args.phoneNumber ?? player.phoneNumber,
      }, { merged: !!player.mergedFrom });
      if (!format.ok) throw new ConvexError(format.error);
      partner = format.partner;
    }

    const { id, basePrice, categoryId, gender, partner: _partner, ...rest } = args;
    // null → clear the field (patching undefined removes it).
    const updates = {
      ...rest,
      ...(basePrice !== undefined ? { basePrice: basePrice ?? undefined } : {}),
      ...(categoryId !== undefined
        ? { categoryId: categoryId ?? undefined }
        : {}),
      ...(gender !== undefined ? { gender: gender ?? undefined } : {}),
      ...(args.partner !== undefined ? { partner } : {}),
    };

    await ctx.db.patch(id, {
      ...updates,
      ...(args.phoneNumber !== undefined ? { phoneNumber } : {}),
      updatedAt: Date.now(),
    });

    // basePrice or category may have changed on a pending player — refresh min
    // pending base price (cheap no-op write when nothing count-relevant changed).
    await syncTournamentAuctionCounts(ctx, player.tournamentId);

    // Phone numbers are PII — record that they changed, not their values.
    const { phoneNumber: _phone, partner: _partnerPhone, ...auditable } = updates;
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "update_player",
      targetType: "player",
      targetId: id,
      previousData: Object.fromEntries(
        Object.keys(auditable).map((k) => [k, player[k as keyof typeof player]]),
      ),
      newData: {
        ...auditable,
        ...(args.phoneNumber !== undefined ? { phoneNumberChanged: true } : {}),
        ...(args.partner !== undefined ? { partnerChanged: true } : {}),
      },
      tournamentId: player.tournamentId,
    });

    return { success: true };
  },
});

/** Delete a player. Cannot delete sold or in-auction players. */
export const deletePlayer = mutation({
  args: { id: v.id("players") },
  handler: async (ctx, args) => {
    const player = await ctx.db.get(args.id);
    if (!player) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, player.tournamentId, OWNER_ONLY);

    // Cannot delete sold players
    if (player.auctionStatus === "sold") {
      throw new ConvexError(
        "Cannot delete sold player. They are assigned to a team.",
      );
    }

    // Cannot delete player in auction
    if (player.auctionStatus === "in_auction") {
      throw new ConvexError("Cannot delete player currently in auction");
    }

    // Unlink from any team that had this player as captain (the denormalized
    // captain display fields are kept, matching manual-entry behavior)
    const teams = await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", player.tournamentId),
      )
      .collect();
    await Promise.all(
      teams
        .filter((t) => t.captainPlayerId === args.id)
        .map((t) =>
          ctx.db.patch(t._id, {
            captainPlayerId: undefined,
            updatedAt: Date.now(),
          }),
        ),
    );

    await ctx.db.delete(args.id);

    // Player removed from the pool — refresh denormalized counts.
    await syncTournamentAuctionCounts(ctx, player.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "delete_player",
      targetType: "player",
      targetId: args.id,
      previousData: {
        name: player.name,
        auctionStatus: player.auctionStatus,
        playerNumber: player.playerNumber,
      },
      tournamentId: player.tournamentId,
    });

    return { success: true };
  },
});

/** "Right" / "Left" (legacy rows) as the partner stores a hand. */
function partnerHand(hand: Doc<"players">["battingBowlingHand"]): Partner["battingBowlingHand"] {
  return hand === "Left" || hand === "Left-handed" ? "Left-handed" : "Right-handed";
}

const rolesOf = (role: Doc<"players">["role"]): string[] => (Array.isArray(role) ? role : [role]);

/**
 * Couple tournaments: merge two solo players (any genders) into one couple,
 * so they are auctioned together. The first player's row (`playerId`) becomes
 * the couple: it keeps its id, number, category and base price, and its name
 * becomes "First & Second". The second becomes its partner, with name and
 * photo. Both genders are kept when both players have one, else neither. The second's row is removed and saved on the
 * couple (mergedFrom) for splitCouple. Both must be pending and neither a
 * captain.
 */
export const mergeCouple = mutation({
  args: { playerId: v.id("players"), partnerPlayerId: v.id("players") },
  handler: async (ctx, args) => {
    const first = await ctx.db.get(args.playerId);
    if (!first) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, first.tournamentId, OWNER_ONLY);

    if (args.playerId === args.partnerPlayerId) throw new ConvexError("Choose two different players to merge");
    const second = await ctx.db.get(args.partnerPlayerId);
    if (!second) throw new ConvexError("Player not found");
    if (second.tournamentId !== first.tournamentId) {
      throw new ConvexError("Both players must be in the same tournament");
    }
    const tournament = await ctx.db.get(first.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    if (tournament.settings.format !== "couple") {
      throw new ConvexError("Players can only be merged in couple tournaments");
    }
    for (const p of [first, second]) {
      if (p.partner) throw new ConvexError(`${p.name} is already a couple`);
      if (p.auctionStatus !== "pending") {
        throw new ConvexError(`${p.name} has already been in the auction. Only players who haven't been in the auction can be merged.`);
      }
    }
    // A couple records both genders or neither: players added without one
    // (older entries, imports) merge too, and no gender is made up.
    const genders = first.gender && second.gender ? { first: first.gender, second: second.gender } : undefined;

    const teams = await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", first.tournamentId))
      .collect();
    for (const p of [first, second]) {
      const captainOf = teams.find((t) => t.captainPlayerId === p._id);
      if (captainOf) throw new ConvexError(`${p.name} is ${captainOf.name}'s captain. Change the captain first.`);
    }

    // A couple needs two contact numbers. Solo entries may share one (a parent
    // registering two players), so name both and say how to fix it.
    const firstPhone = normalizePhone(first.phoneNumber);
    const secondPhone = normalizePhone(second.phoneNumber);
    if (firstPhone.ok && secondPhone.ok && firstPhone.phone && firstPhone.phone === secondPhone.phone) {
      throw new ConvexError(
        `Can't merge: ${first.name} and ${second.name} have the same phone number. A couple needs two different numbers: edit one of them in Manage Players, then merge.`,
      );
    }

    // The couple as it will be must be valid, like one entered by hand.
    const format = validateEntryFormat(tournament, {
      gender: genders?.first,
      ranking: first.ranking,
      role: rolesOf(first.role),
      phoneNumber: first.phoneNumber,
      partner: {
        name: second.name,
        photoUrl: second.photoUrl,
        gender: genders?.second,
        phoneNumber: second.phoneNumber,
        age: second.age,
        role: rolesOf(second.role),
        battingBowlingHand: partnerHand(second.battingBowlingHand),
        tshirtSize: second.tshirtSize,
        jerseyNumber: second.jerseyNumber,
        ranking: second.ranking,
      },
    }, { merged: true });
    if (!format.ok) {
      // Partner errors already name the partner; name the first player too.
      const error = format.error.startsWith(`${second.name}: `) ? format.error : `${first.name}: ${format.error}`;
      throw new ConvexError(`Can't merge: ${error}`);
    }

    // The second's registration (if any) now belongs to the couple, so it
    // can't be unapproved from under it; splitCouple points it back.
    const registration = await ctx.db
      .query("registrations")
      .withIndex("by_player", (q) => q.eq("playerId", second._id))
      .first();
    if (registration) await ctx.db.patch(registration._id, { playerId: first._id });

    const {
      _id,
      _creationTime,
      tournamentId: _tournament,
      auctionStatus: _status,
      updatedAt: _updated,
      soldPrice: _price,
      teamId: _team,
      partner: _partner,
      mergedFrom: _merged,
      ...secondRow
    } = second;
    const name = `${first.name} & ${second.name}`;
    const now = Date.now();
    await ctx.db.patch(first._id, {
      name,
      gender: genders?.first,
      partner: format.partner,
      mergedFrom: {
        name: first.name,
        gender: first.gender,
        mergedAt: now,
        partnerPlayer: { ...secondRow, playerId: second._id, registrationId: registration?._id },
      },
      updatedAt: now,
    });
    await ctx.db.delete(second._id);

    // One fewer entry in the pool.
    await syncTournamentAuctionCounts(ctx, first.tournamentId);
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "merge_couple",
      targetType: "player",
      targetId: first._id,
      previousData: {
        first: { playerId: first._id, name: first.name, playerNumber: first.playerNumber },
        second: { playerId: second._id, name: second.name, playerNumber: second.playerNumber },
      },
      newData: { name },
      tournamentId: first.tournamentId,
    });

    return { success: true as const, coupleId: first._id };
  },
});

/**
 * Undo mergeCouple while the couple is still pending: the kept row gets its
 * name and gender back and loses the partner; the other player's row is created again
 * from what was saved, with any edits made to the partner since, its old
 * player number (or the next one if it was reused) and its registration.
 */
export const splitCouple = mutation({
  args: { playerId: v.id("players") },
  handler: async (ctx, args) => {
    const couple = await ctx.db.get(args.playerId);
    if (!couple) throw new ConvexError("Player not found");
    const admin = await requireTournamentRole(ctx, couple.tournamentId, OWNER_ONLY);

    const merged = couple.mergedFrom;
    if (!merged || !couple.partner) {
      throw new ConvexError("This couple wasn't made by merging two players, so it can't be split. Edit it to remove the partner instead.");
    }
    if (couple.auctionStatus !== "pending") {
      throw new ConvexError(`${couple.name} has already been in the auction and can't be split`);
    }
    const tournament = await ctx.db.get(couple.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    const players = await ctx.db
      .query("players")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", couple.tournamentId))
      .collect();
    assertPlayerCapacity(tournament, players.length, 1);

    const { playerId: oldId, registrationId, ...saved } = merged.partnerPlayer;
    const numberTaken = players.some((p) => p.playerNumber === saved.playerNumber);
    const nextNumber = players.reduce((max, p) => Math.max(max, p.playerNumber || 0), 0) + 1;
    // Edits made to the partner while merged win over the saved copy.
    const { name, photoUrl, gender, ...partnerFields } = couple.partner;
    const now = Date.now();
    const partnerId = await ctx.db.insert("players", {
      ...saved,
      ...partnerFields,
      name: name ?? saved.name,
      photoUrl: photoUrl ?? saved.photoUrl,
      // Not recorded on a couple merged without genders: keep the saved one.
      gender: gender ?? saved.gender,
      tournamentId: couple.tournamentId,
      playerNumber: saved.playerNumber !== undefined && numberTaken ? nextNumber : saved.playerNumber,
      // A category deleted meanwhile: fall back to the tournament's price.
      categoryId: unknownCategoryError(saved.categoryId, tournament) ? undefined : saved.categoryId,
      auctionStatus: "pending",
      updatedAt: now,
    });
    await ctx.db.patch(couple._id, {
      name: merged.name,
      gender: merged.gender,
      partner: undefined,
      mergedFrom: undefined,
      updatedAt: now,
    });

    const registration = registrationId ? await ctx.db.get(registrationId) : null;
    if (registration && registration.playerId === couple._id) {
      await ctx.db.patch(registration._id, { playerId: partnerId });
    }

    await syncTournamentAuctionCounts(ctx, couple.tournamentId);
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "split_couple",
      targetType: "player",
      targetId: couple._id,
      previousData: { name: couple.name, mergedPlayerId: oldId },
      newData: { firstName: merged.name, secondName: name ?? saved.name, secondPlayerId: partnerId },
      tournamentId: couple.tournamentId,
    });

    return { success: true as const, partnerId };
  },
});

/**
 * Couple tournaments: number every entry 1..N in the players PDF's order
 * (registered couples, merged couples, solos; orderForCouplePdf), so the PDF
 * and the auction screen show the same numbers. Only before the auction
 * starts: once a player has been in it, numbers are what people bid on.
 */
export const renumberInPdfOrder = mutation({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    if (tournament.settings.format !== "couple") {
      throw new ConvexError("Players can only be renumbered this way in couple tournaments");
    }
    const players = await ctx.db
      .query("players")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
      .collect();
    if (players.some((p) => p.auctionStatus !== "pending")) {
      throw new ConvexError("Player numbers can only be changed before the auction starts");
    }

    const now = Date.now();
    const changes = orderForCouplePdf(players)
      .map((p, index) => ({ id: p._id, from: p.playerNumber, to: index + 1 }))
      .filter((c) => c.from !== c.to);
    for (const c of changes) await ctx.db.patch(c.id, { playerNumber: c.to, updatedAt: now });

    if (changes.length > 0) {
      await logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "renumber_players",
        targetType: "tournament",
        targetId: args.tournamentId,
        previousData: changes.map((c) => ({ playerId: c.id, playerNumber: c.from })),
        newData: changes.map((c) => ({ playerId: c.id, playerNumber: c.to })),
        tournamentId: args.tournamentId,
      });
    }
    return { success: true as const, changed: changes.length };
  },
});

/**
 * Delete all pending/unsold players for a tournament.
 * Sold and in-auction players are always skipped unless `includesSold` is true.
 */
export const deleteAllByTournament = mutation({
  args: {
    tournamentId: v.id("tournaments"),
    includesSold: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const players = await ctx.db
      .query("players")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .collect();

    // Captains are pre-assigned and never auctioned — every other bulk
    // player view/count in this app excludes them (see getAuctionRoster,
    // syncTournamentAuctionCounts). Bulk delete must match, or the
    // confirmation dialog's counts (which already exclude captains)
    // would understate what actually gets deleted.
    const teams = await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .collect();
    const captainPlayerIds = captainIdsOf(teams);

    // Filter out sold players unless explicitly included, and always skip captains
    const playersToDelete = (
      args.includesSold
        ? players.filter((p) => p.auctionStatus !== "in_auction")
        : players.filter(
            (p) =>
              p.auctionStatus !== "sold" && p.auctionStatus !== "in_auction",
          )
    ).filter((p) => !captainPlayerIds.has(p._id));

    // Sold players take their price back to their team, in this same
    // transaction, so purseSpent stays the sum of the squad's prices.
    const refunds = new Map<Id<"teams">, number>();
    for (const p of playersToDelete) {
      if (p.auctionStatus === "sold" && p.teamId && p.soldPrice) {
        refunds.set(p.teamId, (refunds.get(p.teamId) ?? 0) + p.soldPrice);
      }
    }
    const now = Date.now();
    await Promise.all(
      teams
        .filter((team) => refunds.has(team._id))
        .map((team) =>
          ctx.db.patch(team._id, {
            purseRemaining: team.purseRemaining + refunds.get(team._id)!,
            purseSpent: team.purseSpent - refunds.get(team._id)!,
            updatedAt: now,
          }),
        ),
    );

    // Delete in parallel for performance
    await Promise.all(playersToDelete.map((p) => ctx.db.delete(p._id)));

    // Bulk removal — refresh denormalized counts once.
    await syncTournamentAuctionCounts(ctx, args.tournamentId);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "delete_all_players",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: {
        deletedCount: playersToDelete.length,
        includesSold: args.includesSold ?? false,
      },
      newData: { refunds: Object.fromEntries(refunds) },
      tournamentId: args.tournamentId,
    });

    return {
      success: true,
      deletedCount: playersToDelete.length,
      skippedCount: players.length - playersToDelete.length,
    };
  },
});
