// convex/tournamentLinks.ts - Readable tournament links.
//
// A tournament's pages can be opened by its link name instead of its id:
// /register/<slug>, /results/<slug>, /auction/<slug>, /tournament/<slug>.
// proxy.ts (lib/tournamentLinkRouting.ts) calls `resolve` / `resolveAuction`
// and shows the page for the id behind the name.
//
// - A new tournament gets a name made from its title (create, below); a name
//   already taken gets -2, -3, …. Renaming the tournament keeps its link.
// - The owner can change it (setLinkName). Every name a tournament has had
//   stays in `tournamentSlugs`, so earlier links keep working and are never
//   given to another tournament until this one is deleted.
// - Tournaments from before link names get one from backfillLinkNames.
// - The queries read no identity, so every viewer shares one cached result.

import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { logAdminAction, OWNER_ONLY, requireTournamentRole } from "./auth";
import { LINK_NAME_MAX_LENGTH as MAX_LENGTH, RESERVED_LINK_NAMES as RESERVED, slugify, validateLinkName } from "./linkNames";

export { slugify, validateLinkName };

/** A link name that would read as an id in a URL. */
function looksLikeId(ctx: QueryCtx, slug: string): boolean {
  return ctx.db.normalizeId("tournaments", slug) !== null || ctx.db.normalizeId("auctionRooms", slug) !== null;
}

async function slugRow(ctx: QueryCtx, slug: string): Promise<Doc<"tournamentSlugs"> | null> {
  return await ctx.db
    .query("tournamentSlugs")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
}

/**
 * Give a tournament a free link name made from `name` (-2, -3, … when taken)
 * and record it. Returns the name chosen.
 */
export async function claimLinkName(ctx: MutationCtx, tournamentId: Id<"tournaments">, name: string): Promise<string> {
  const base = slugify(name);
  for (let n = 1; n <= 1000; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const candidate = base.slice(0, MAX_LENGTH - suffix.length).replace(/-+$/, "") + suffix;
    if (RESERVED.has(candidate) || looksLikeId(ctx, candidate) || (await slugRow(ctx, candidate))) continue;
    await ctx.db.insert("tournamentSlugs", { slug: candidate, tournamentId, createdAt: Date.now() });
    await ctx.db.patch("tournaments", tournamentId, { slug: candidate });
    return candidate;
  }
  throw new ConvexError("Couldn't choose a link name for this tournament");
}

type Resolved = { tournamentId: Id<"tournaments">; slug: string | null };

async function resolveTournament(ctx: QueryCtx, raw: string): Promise<Resolved | null> {
  const ref = raw.trim();
  if (!ref || ref.length > 100) return null;
  const id = ctx.db.normalizeId("tournaments", ref);
  const tournamentId = id ?? (await slugRow(ctx, ref.toLowerCase()))?.tournamentId;
  if (!tournamentId) return null;
  const tournament = await ctx.db.get("tournaments", tournamentId);
  return tournament ? { tournamentId: tournament._id, slug: tournament.slug ?? null } : null;
}

/** The tournament behind a link name (any case) or an id, with its current link name. */
export const resolve = query({
  args: { ref: v.string() },
  handler: async (ctx, args) => await resolveTournament(ctx, args.ref),
});

/**
 * The auction behind /auction/<ref>: a room id, or a tournament's link name.
 * roomId is null while the tournament has no auction room yet.
 */
export const resolveAuction = query({
  args: { ref: v.string() },
  handler: async (ctx, args) => {
    const ref = args.ref.trim();
    const roomId = ref.length <= 100 ? ctx.db.normalizeId("auctionRooms", ref) : null;
    if (roomId) {
      const room = await ctx.db.get("auctionRooms", roomId);
      if (!room) return null;
      const tournament = await ctx.db.get("tournaments", room.tournamentId);
      return tournament ? { tournamentId: tournament._id, slug: tournament.slug ?? null, roomId: room._id } : null;
    }
    const resolved = await resolveTournament(ctx, ref);
    if (!resolved) return null;
    const room = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", resolved.tournamentId))
      .first();
    return { ...resolved, roomId: room?._id ?? null };
  },
});

/**
 * The owner sets the tournament's link name. Earlier names keep working and
 * stay reserved for this tournament, so switching back to one is allowed.
 */
export const setLinkName = mutation({
  args: { tournamentId: v.id("tournaments"), slug: v.string() },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get("tournaments", args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const owner = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const slug = args.slug.trim().toLowerCase();
    const error = validateLinkName(slug) ?? (looksLikeId(ctx, slug) ? "That link name is reserved" : null);
    if (error) throw new ConvexError(error);
    if (tournament.slug === slug) return { slug };

    const existing = await slugRow(ctx, slug);
    if (existing && existing.tournamentId !== args.tournamentId) {
      throw new ConvexError("That link name is already used by another tournament");
    }
    if (!existing) await ctx.db.insert("tournamentSlugs", { slug, tournamentId: args.tournamentId, createdAt: Date.now() });
    await ctx.db.patch("tournaments", args.tournamentId, { slug, updatedAt: Date.now() });

    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "set_link_name",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: { slug: tournament.slug },
      newData: { slug },
      tournamentId: args.tournamentId,
    });
    return { slug };
  },
});

/**
 * One-off: give every tournament from before link names one, oldest first so
 * the oldest keeps the plain name. Idempotent; run once after deploying:
 *   npx convex run tournamentLinks:backfillLinkNames
 */
export const backfillLinkNames = internalMutation({
  args: {},
  handler: async (ctx) => {
    let named = 0;
    for (const tournament of await ctx.db.query("tournaments").collect()) {
      if (tournament.slug) continue;
      await claimLinkName(ctx, tournament._id, tournament.name);
      named++;
    }
    return { named };
  },
});
