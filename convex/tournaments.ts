import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, type PaginationResult } from "convex/server";
import { mutation, query, type QueryCtx } from "./_generated/server";
import {
  getCurrentUser,
  getTournamentRole,
  logAdminAction,
  OWNER_ONLY,
  requireTournamentRole,
  requireUser,
} from "./auth";
import type { Doc, Id } from "./_generated/dataModel";
import {
  DEFAULT_BASE_PRICE,
  DEFAULT_BID_TIMER_SECONDS,
  teamPurseTotal,
  validateBidTimerSeconds,
  formatPrice,
} from "./bidRules";
import {
  categoryValidator,
  incrementSlabValidator,
  presentationOrderValidator,
  sponsorValidator,
  squadRuleValidator,
  tournamentFormatValidator,
} from "./ruleValidators";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { initialPlan } from "./plans";
import { canCreateTournament, canUploadTournamentLogo, isSuperAdmin, runsAuction } from "./policy";
import { takeSnapshot } from "./snapshots";
import { scheduleTournamentPurge } from "./fileCleanup";
import { assertImageUrl } from "./uploads";
import { assertFitsOneTransaction, inChunks } from "./batch";
import { claimLinkName } from "./tournamentLinks";
import { scheduleAuctionReminder } from "./notifications";
import {
  confirmsTournamentName,
  normalizeFooterText,
  normalizePaymentQrUrl,
  normalizeSponsors,
  registrationFeeFor,
  validateCategories,
  validateIncrementSlabs,
  validateRegistrationFee,
  validateSettings,
  validateSquadRules,
  validateTournamentName,
} from "./validation";

/** Logos must be our own upload (uploads.ts, AUDIT 2026-11 SEC-004). */
function assertUploadedLogo(logoUrl: string | undefined) {
  assertImageUrl(logoUrl, "Upload the logo with the logo button");
}

// Who may bid (see schema.ts). Not a locked setting: the auctioneer can fall
// back to "admin_only" mid-auction.
const bidModeValidator = v.optional(
  v.union(v.literal("admin_only"), v.literal("confirm"), v.literal("open")),
);

export const create = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    logoUrl: v.optional(v.string()),
    settings: v.object({
      basePurse: v.number(),
      minBidIncrement: v.number(),
      // Advisory countdown: 0 = off, 10–120s. Absent = 30s (older clients).
      bidTimerSeconds: v.optional(v.number()),
      maxPlayersPerTeam: v.number(),
      basePrice: v.optional(v.number()),
      footerText: v.optional(v.string()),
      bidMode: bidModeValidator,
      categories: v.optional(v.array(categoryValidator)),
      incrementSlabs: v.optional(v.array(incrementSlabValidator)),
      presentationOrder: presentationOrderValidator,
      squadRules: v.optional(v.array(squadRuleValidator)),
      registrationOpen: v.optional(v.boolean()),
      registrationFee: v.optional(v.number()),
      coupleRegistrationFee: v.optional(v.number()),
      // "couple" or "standard" (absent = standard). See tournaments:update.
      format: tournamentFormatValidator,
    }),
  },
  handler: async (ctx, args) => {
    // Organisers (and the super-admin) create tournaments and become the owner.
    const user = await requireUser(ctx);
    if (!canCreateTournament(user)) {
      throw new ConvexError("Only organisers can create tournaments");
    }

    // Validation (shared with update — convex/validation.ts)
    const error =
      validateTournamentName(args.name) ?? validateSettings(args.settings);
    if (error) throw new ConvexError(error);

    // Bid timer: 0 = off, else 10–120s. Omitted means the 30s default.
    if (args.settings.bidTimerSeconds !== undefined) {
      const timerError = validateBidTimerSeconds(args.settings.bidTimerSeconds);
      if (timerError) throw new ConvexError(timerError);
    }
    const rulesError = validateRuleSettings(args.settings);
    if (rulesError) throw new ConvexError(rulesError);
    assertUploadedLogo(args.logoUrl);

    const footer = normalizeFooterText(args.settings.footerText);
    if (!footer.ok) throw new ConvexError(footer.error);

    const tournamentId = await ctx.db.insert("tournaments", {
      name: args.name,
      description: args.description,
      logoUrl: args.logoUrl,
      createdBy: user._id,
      status: "draft",
      plan: initialPlan(),
      settings: { ...args.settings, footerText: footer.text },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("tournamentStaff", {
      tournamentId,
      userId: user._id,
      role: "owner",
      createdAt: Date.now(),
    });
    // Its readable link: /register/<name>, /auction/<name>, …
    await claimLinkName(ctx, tournamentId, args.name);

    return tournamentId;
  },
});

/**
 * The super-admin's tournament picker (/admin/audit): every tournament's id and
 * name, newest first. Anyone else gets []. It used to return whole documents
 * to any signed-in user, including other organisers' plans and payment
 * references (AUDIT 2026-11 SEC-001).
 */
export const listAll = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (args.limit !== undefined && args.limit <= 0) {
      throw new ConvexError("limit must be a positive number");
    }
    if (!isSuperAdmin(await getCurrentUser(ctx))) return [];
    const tournamentsQuery = ctx.db.query("tournaments").order("desc");
    const rows =
      args.limit === undefined
        ? await tournamentsQuery.collect()
        : await tournamentsQuery.take(Math.max(1, Math.min(args.limit, 100)));
    return rows.map((t) => ({ _id: t._id, name: t.name }));
  },
});

/**
 * A tournament for its pages. Its staff (and the super-admin) get the whole
 * document; any other signed-in user gets it without the commercial and
 * internal fields: the plan (tier, payment reference, grant reason), who
 * created it, and the derived auction counts (AUDIT 2026-11 SEC-001).
 * Deactivated tournaments are only reachable by their staff.
 */
/** Whether the tournament has any player or registration (format is then fixed). */
async function hasEntries(ctx: QueryCtx, tournamentId: Id<"tournaments">): Promise<boolean> {
  const [player, registration] = await Promise.all([
    ctx.db.query("players").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).first(),
    ctx.db.query("registrations").withIndex("by_tournament", (q) => q.eq("tournamentId", tournamentId)).first(),
  ]);
  return player !== null || registration !== null;
}

/** For the settings modal: true once the tournament type can no longer change. Owners only. */
export const formatLocked = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    return await hasEntries(ctx, args.tournamentId);
  },
});

export const getById = query({
  args: { id: v.id("tournaments") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const tournament = await ctx.db.get(args.id);
    if (!tournament) return null;

    // Owners and auctioneers get the whole document; registration admins the
    // public fields, even while the tournament is deactivated.
    const role = await getTournamentRole(ctx, args.id);
    if (runsAuction(role)) return tournament;
    if (tournament.isActive === false && !role) return null;

    const { plan: _plan, createdBy: _createdBy, auctionCounts: _auctionCounts, ...publicFields } = tournament;
    return publicFields;
  },
});

/**
 * Name, tournament logo, organisation logo and sponsors, for the broadcast
 * overlay (no sign-in) and the player/team PDFs. Identity-free so every viewer
 * shares one cached result; kept out of auctions:getAuctionRoster because it
 * never changes during an auction. Null for a missing or deactivated tournament,
 * or an id that isn't a tournament's.
 */
export const getBranding = query({
  // A string, not v.id: the auction QR page passes ?tournament= from its link
  // as is, and a mangled id should show the QR without branding, not fail.
  args: { tournamentId: v.string() },
  handler: async (ctx, args) => {
    const tournamentId = ctx.db.normalizeId("tournaments", args.tournamentId);
    const tournament = tournamentId ? await ctx.db.get(tournamentId) : null;
    if (!tournament || tournament.isActive === false) return null;
    return {
      name: tournament.name,
      logoUrl: tournament.logoUrl,
      organizationLogoUrl: tournament.organizationLogoUrl,
      sponsors: tournament.sponsors ?? [],
    };
  },
});

/**
 * What the team sign-up page (/tournament/<id>/join-team) shows before
 * anyone registers: name, logo, and whether teams can still be added.
 * Identity-free; null for a deactivated or missing tournament.
 */
export const getJoinTeamInfo = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament || tournament.isActive === false) return null;
    return { name: tournament.name, logoUrl: tournament.logoUrl, open: tournament.status !== "completed" };
  },
});

/**
 * The caller's access to a tournament, for showing or hiding controls:
 * "super_admin", "owner", "auctioneer", "registrar" or null. The server re-checks every
 * action, so this is for UI only.
 */
export const myRole = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    return await getTournamentRole(ctx, args.tournamentId);
  },
});

/** Tournaments the caller is on the staff of, newest first, with their role. */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query("tournamentStaff")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const tournaments = await Promise.all(
      rows.map(async (row) => {
        const t = await ctx.db.get(row.tournamentId);
        return t ? { ...t, myRole: row.role } : null;
      }),
    );
    return tournaments
      .filter((t): t is NonNullable<typeof t> => t !== null)
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

// ═══════════════════════════════════════════════════════════════════════════
// DASHBOARD LISTINGS (one per role, paginated on the server)
// ═══════════════════════════════════════════════════════════════════════════

/** What a dashboard card shows. Never settings an organiser keeps private. */
function tournamentCard(t: Doc<"tournaments">, isLive: boolean) {
  return {
    _id: t._id,
    name: t.name,
    description: t.description,
    logoUrl: t.logoUrl,
    status: t.status,
    isActive: t.isActive,
    createdAt: t.createdAt,
    basePurse: t.settings.basePurse,
    maxPlayersPerTeam: t.settings.maxPlayersPerTeam,
    format: t.settings.format ?? "standard",
    isLive,
  };
}
export type TournamentCard = ReturnType<typeof tournamentCard>;

/**
 * Tournaments with an auction running now (live or paused, rehearsals
 * excluded). Reads only the live/paused slice of auctionRooms, which changes
 * once per player, never per bid (bids go to liveBids).
 */
async function liveTournamentIds(ctx: QueryCtx): Promise<Set<Id<"tournaments">>> {
  const rooms = await Promise.all(
    (["live", "paused"] as const).map((status) =>
      ctx.db.query("auctionRooms").withIndex("by_status", (q) => q.eq("status", status)).take(200),
    ),
  );
  return new Set(rooms.flat().filter((r) => !r.rehearsal).map((r) => r.tournamentId));
}

const dashboardStatus = v.optional(v.union(v.literal("live"), v.literal("upcoming"), v.literal("completed")));
type DashboardStatus = "live" | "upcoming" | "completed" | "inactive" | undefined;

/**
 * One page of tournaments for a status filter. "live" is the (small) set of
 * running auctions, returned whole; other filters leave live ones out,
 * because the dashboard shows those on top ("inactive" keeps them).
 * "upcoming" = not completed.
 */
async function pageTournaments(
  ctx: QueryCtx,
  args: {
    status: DashboardStatus;
    includeDeactivated: boolean;
    paginationOpts: { numItems: number; cursor: string | null };
  },
): Promise<PaginationResult<TournamentCard>> {
  const live = await liveTournamentIds(ctx);
  const shown = (t: Doc<"tournaments">) => args.includeDeactivated || t.isActive !== false;

  if (args.status === "live") {
    const docs = await Promise.all([...live].map((id) => ctx.db.get(id)));
    const page = docs
      .filter((t): t is Doc<"tournaments"> => t !== null && shown(t))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => tournamentCard(t, true));
    return { page, isDone: true, continueCursor: "" };
  }

  // "inactive" is an admin lookup, not a section under the live strip.
  const liveIds = args.status === "inactive" ? [] : [...live];
  const status = args.status;
  const base =
    status === "completed"
      ? ctx.db.query("tournaments").withIndex("by_status", (q) => q.eq("status", "completed"))
      : ctx.db.query("tournaments");
  const result = await base
    .order("desc")
    .filter((q) =>
      q.and(
        args.includeDeactivated ? true : q.neq(q.field("isActive"), false),
        status === "inactive" ? q.eq(q.field("isActive"), false) : true,
        status === "upcoming" ? q.neq(q.field("status"), "completed") : true,
        ...liveIds.map((id) => q.neq(q.field("_id"), id)),
      ),
    )
    .paginate(args.paginationOpts);
  return { ...result, page: result.page.map((t) => tournamentCard(t, false)) };
}

/**
 * Public tournaments for viewers and the organiser's "All" tab. Reads no
 * identity, so every viewer shares one cached result; deactivated
 * tournaments never appear (their staff see them under "My").
 */
export const listPublic = query({
  args: { status: dashboardStatus, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) =>
    await pageTournaments(ctx, { status: args.status, includeDeactivated: false, paginationOpts: args.paginationOpts }),
});

/** The organiser's "My" tab: tournaments they're on the staff of, with their role. */
export const listMinePaged = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) return { page: [], isDone: true, continueCursor: "" };
    const live = await liveTournamentIds(ctx);
    const result = await ctx.db
      .query("tournamentStaff")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (row) => {
        const t = await ctx.db.get(row.tournamentId);
        return t ? { ...tournamentCard(t, live.has(t._id)), myRole: row.role } : null;
      }),
    );
    return { ...result, page: page.filter((c) => c !== null) };
  },
});

/** Every tournament, deactivated included, for the super-admin. Others get nothing. */
export const listForAdmin = query({
  args: {
    status: v.optional(v.union(v.literal("live"), v.literal("upcoming"), v.literal("completed"), v.literal("inactive"))),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    if (!isSuperAdmin(await getCurrentUser(ctx))) return { page: [], isDone: true, continueCursor: "" };
    return await pageTournaments(ctx, { status: args.status, includeDeactivated: true, paginationOpts: args.paginationOpts });
  },
});

/**
 * A team owner's tournaments: where they own a team (teamMembers) or asked
 * for one (teamRequests). A handful per user, so no paging.
 */
export const listForTeamOwner = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const [memberships, requests, live] = await Promise.all([
      ctx.db.query("teamMembers").withIndex("by_user", (q) => q.eq("userId", user._id)).take(100),
      ctx.db.query("teamRequests").withIndex("by_user", (q) => q.eq("userId", user._id)).take(100),
      liveTournamentIds(ctx),
    ]);
    const byTournament = new Map<Id<"tournaments">, { teamName: string; teamStatus: "owner" | "viewer" | Doc<"teamRequests">["status"] }>();
    for (const r of requests) {
      if (r.status !== "approved") byTournament.set(r.tournamentId, { teamName: r.name, teamStatus: r.status });
    }
    const memberTeams = await Promise.all(memberships.map((m) => ctx.db.get(m.teamId)));
    memberships.forEach((m, i) => {
      const team = memberTeams[i];
      if (team) byTournament.set(m.tournamentId, { teamName: team.name, teamStatus: m.role });
    });
    const rows = await Promise.all(
      [...byTournament].map(async ([id, team]) => {
        const t = await ctx.db.get(id);
        return t && t.isActive !== false ? { ...tournamentCard(t, live.has(id)), ...team } : null;
      }),
    );
    return rows.filter((r) => r !== null).sort((a, b) => b.createdAt - a.createdAt);
  },
});

type TournamentSettings = Doc<"tournaments">["settings"];

/**
 * True when a money or squad setting differs from what is stored. Absent
 * optional values compare as their server-side defaults, so a client that
 * resends the defaults does not trip the live-auction lock.
 */
function settingsChanged(
  current: TournamentSettings,
  next: TournamentSettings,
): boolean {
  return (
    next.basePurse !== current.basePurse ||
    next.minBidIncrement !== current.minBidIncrement ||
    next.maxPlayersPerTeam !== current.maxPlayersPerTeam ||
    (next.basePrice ?? DEFAULT_BASE_PRICE) !==
      (current.basePrice ?? DEFAULT_BASE_PRICE) ||
    (next.bidTimerSeconds !== undefined &&
      next.bidTimerSeconds !==
        (current.bidTimerSeconds ?? DEFAULT_BID_TIMER_SECONDS)) ||
    (next.categories !== undefined &&
      !sameJson(next.categories, current.categories ?? [])) ||
    (next.incrementSlabs !== undefined &&
      !sameJson(next.incrementSlabs, current.incrementSlabs ?? [])) ||
    (next.presentationOrder !== undefined &&
      next.presentationOrder !== (current.presentationOrder ?? "random")) ||
    (next.squadRules !== undefined &&
      !sameJson(next.squadRules, current.squadRules ?? []))
  );
}

/** Order-sensitive structural equality for small settings arrays. */
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Categories, increment slabs and squad rules, checked against the new settings. */
function validateRuleSettings(settings: {
  basePurse: number;
  maxPlayersPerTeam: number;
  categories?: TournamentSettings["categories"];
  incrementSlabs?: TournamentSettings["incrementSlabs"];
  squadRules?: TournamentSettings["squadRules"];
}): string | null {
  return (
    (settings.categories
      ? validateCategories(settings.categories, settings.basePurse)
      : null) ??
    (settings.incrementSlabs
      ? validateIncrementSlabs(settings.incrementSlabs, settings.basePurse)
      : null) ??
    (settings.squadRules
      ? validateSquadRules(
          settings.squadRules,
          (settings.categories ?? []).map((c) => c.id),
          settings.maxPlayersPerTeam,
        )
      : null)
  );
}

export const update = mutation({
  args: {
    id: v.id("tournaments"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    logoUrl: v.optional(v.string()),
    // The organising body's logo on the registration form. "" removes it.
    organizationLogoUrl: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("draft"),
        v.literal("setup"),
        v.literal("active"),
        v.literal("completed"),
      ),
    ),
    settings: v.optional(
      v.object({
        basePurse: v.number(),
        minBidIncrement: v.number(),
        // Optional: omitted keeps the stored value (see create).
        bidTimerSeconds: v.optional(v.number()),
        maxPlayersPerTeam: v.number(),
        basePrice: v.optional(v.number()),
        // Not a locked setting: editable during a live auction.
        footerText: v.optional(v.string()),
        // Not a locked setting either (see bidModeValidator).
        bidMode: bidModeValidator,
        // Locked while live. Omitted keeps the stored value; [] clears it.
        categories: v.optional(v.array(categoryValidator)),
        incrementSlabs: v.optional(v.array(incrementSlabValidator)),
        presentationOrder: presentationOrderValidator,
        squadRules: v.optional(v.array(squadRuleValidator)),
        // Not locked: registration can open or close at any time.
        registrationOpen: v.optional(v.boolean()),
        registrationFee: v.optional(v.number()),
        // Couple tournaments' couple-entry fee. Omitted keeps the stored one.
        coupleRegistrationFee: v.optional(v.number()),
        // Not locked. Omitted keeps the stored QR; "" removes it.
        paymentQrUrl: v.optional(v.string()),
        // Not tied to the live lock, but fixed once any player or
        // registration exists. Omitted keeps the stored format.
        format: tournamentFormatValidator,
      }),
    ),
    // Shown on the registration form. Not locked; [] removes them all.
    sponsors: v.optional(v.array(sponsorValidator)),
  },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.id);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.id, OWNER_ONLY);
    if (args.logoUrl !== undefined && args.logoUrl !== tournament.logoUrl) {
      if (!canUploadTournamentLogo(await getTournamentRole(ctx, args.id, admin))) {
        throw new ConvexError("Only the tournament's owner can change its logo");
      }
      assertUploadedLogo(args.logoUrl);
    }
    if (args.organizationLogoUrl !== undefined && args.organizationLogoUrl !== (tournament.organizationLogoUrl ?? "")) {
      if (!canUploadTournamentLogo(await getTournamentRole(ctx, args.id, admin))) {
        throw new ConvexError("Only the tournament's owner can change the organisation logo");
      }
      assertUploadedLogo(args.organizationLogoUrl);
    }

    // Cannot edit completed tournaments
    if (tournament.status === "completed") {
      throw new ConvexError("Cannot edit tournament after it is completed");
    }

    if (args.name !== undefined) {
      const nameError = validateTournamentName(args.name);
      if (nameError) throw new ConvexError(nameError);
    }

    // Merged settings we'll actually write (preserving the stored bid timer).
    // Stays undefined when the caller sent settings identical to the stored
    // ones, so name/description/logo edits work during a live auction.
    let nextSettings: typeof args.settings = undefined;

    // Footer text is presentation only — never locked. An omitted footerText
    // keeps the stored one; an empty string clears it.
    let footerText = tournament.settings.footerText;
    if (args.settings?.footerText !== undefined) {
      const footer = normalizeFooterText(args.settings.footerText);
      if (!footer.ok) throw new ConvexError(footer.error);
      footerText = footer.text;
      if (footerText !== tournament.settings.footerText) {
        nextSettings = { ...tournament.settings, footerText };
      }
    }

    // Bid mode is never locked either. An omitted bidMode keeps the stored one.
    const bidMode = args.settings?.bidMode ?? tournament.settings.bidMode;
    if (bidMode !== tournament.settings.bidMode) {
      nextSettings = { ...(nextSettings ?? tournament.settings), bidMode };
    }

    // Nor are the public registration form settings.
    const registrationOpen = args.settings?.registrationOpen ?? tournament.settings.registrationOpen;
    const registrationFee = args.settings?.registrationFee ?? tournament.settings.registrationFee;
    const coupleRegistrationFee = args.settings?.coupleRegistrationFee ?? tournament.settings.coupleRegistrationFee;
    const feeError =
      validateRegistrationFee(registrationFee) ?? validateRegistrationFee(coupleRegistrationFee, "Couple registration fee");
    if (feeError) throw new ConvexError(feeError);
    let paymentQrUrl = tournament.settings.paymentQrUrl;
    if (args.settings?.paymentQrUrl !== undefined) {
      const qr = normalizePaymentQrUrl(args.settings.paymentQrUrl, tournament.settings.paymentQrUrl);
      if (!qr.ok) throw new ConvexError(qr.error);
      paymentQrUrl = qr.url;
    }
    if (
      registrationOpen !== tournament.settings.registrationOpen ||
      registrationFee !== tournament.settings.registrationFee ||
      coupleRegistrationFee !== tournament.settings.coupleRegistrationFee ||
      paymentQrUrl !== tournament.settings.paymentQrUrl
    ) {
      nextSettings = { ...(nextSettings ?? tournament.settings), registrationOpen, registrationFee, coupleRegistrationFee, paymentQrUrl };
    }

    // Tournament type (standard / couple): every entry was made for the
    // current one, so it can't change once anyone is entered.
    const formatChanged =
      args.settings?.format !== undefined &&
      args.settings.format !== (tournament.settings.format ?? "standard");
    const format = formatChanged ? args.settings?.format : tournament.settings.format;
    if (formatChanged) {
      if (await hasEntries(ctx, args.id)) {
        throw new ConvexError("Tournament type can't change after players or registrations exist");
      }
      nextSettings = { ...(nextSettings ?? tournament.settings), format };
    }

    let sponsors = tournament.sponsors;
    if (args.sponsors !== undefined) {
      const normalized = normalizeSponsors(
        args.sponsors,
        new Set((tournament.sponsors ?? []).flatMap((s) => (s.logoUrl ? [s.logoUrl] : []))),
      );
      if (!normalized.ok) throw new ConvexError(normalized.error);
      sponsors = normalized.sponsors;
    }

    if (args.settings && settingsChanged(tournament.settings, args.settings)) {
      const settingsError = validateSettings(args.settings);
      if (settingsError) throw new ConvexError(settingsError);

      // Settings are locked once the auction is actually running (live/paused).
      // To change them, the admin must restart the auction (which returns the
      // room to "waiting"). This keeps every place that reads the settings
      // consistent for the duration of a live auction.
      const rooms = await ctx.db
        .query("auctionRooms")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect();
      const auctionRunning = rooms.some(
        (r) => r.status === "live" || r.status === "paused",
      );
      if (auctionRunning) {
        throw new ConvexError(
          "Settings are locked while the auction is running. Restart the auction to change settings.",
        );
      }

      // Guard against maxPlayersPerTeam being dropped below a team's already
      // -sold squad size — startNextPlayer treats that team as "full" and can
      // end the auction early for everyone else.
      const soldPlayers = await ctx.db
        .query("players")
        .withIndex("by_tournament_status", (q) =>
          q.eq("tournamentId", args.id).eq("auctionStatus", "sold"),
        )
        .collect();
      const maxSoldForOneTeam = soldPlayers.reduce((counts, p) => {
        if (p.teamId) counts.set(p.teamId, (counts.get(p.teamId) ?? 0) + 1);
        return counts;
      }, new Map<string, number>());
      const highestSquadSize = Math.max(0, ...maxSoldForOneTeam.values());
      if (args.settings.maxPlayersPerTeam < highestSquadSize) {
        throw new ConvexError(
          `Max players per team can't be less than ${highestSquadSize} — a team already has that many sold players`,
        );
      }

      // Bid timer: 0 = off, else 10–120s (see create).
      if (args.settings.bidTimerSeconds !== undefined) {
        const timerError = validateBidTimerSeconds(
          args.settings.bidTimerSeconds,
        );
        if (timerError) throw new ConvexError(timerError);
      }

      // Categories and slabs: omitted keeps the stored ones.
      const categories =
        args.settings.categories ?? tournament.settings.categories;
      const incrementSlabs =
        args.settings.incrementSlabs ?? tournament.settings.incrementSlabs;
      const squadRules =
        args.settings.squadRules ?? tournament.settings.squadRules;

      // Removing a category a squad rule still uses gets a clearer message
      // than the generic "rule refers to a category that doesn't exist".
      const categoryIds = new Set((categories ?? []).map((c) => c.id));
      const orphaned = (squadRules ?? []).find(
        (r) => r.categoryId !== undefined && !categoryIds.has(r.categoryId),
      );
      const orphanedName = tournament.settings.categories?.find(
        (c) => c.id === orphaned?.categoryId,
      )?.name;
      if (orphaned && orphanedName && !args.settings.squadRules) {
        throw new ConvexError(
          `${orphanedName} is used by a squad rule. Remove the rule first.`,
        );
      }

      const rulesError = validateRuleSettings({
        basePurse: args.settings.basePurse,
        maxPlayersPerTeam: args.settings.maxPlayersPerTeam,
        categories,
        incrementSlabs,
        squadRules,
      });
      if (rulesError) throw new ConvexError(rulesError);

      // A category still assigned to players can't be removed: their base
      // price would silently fall back to the tournament default.
      const keptIds = new Set((categories ?? []).map((c) => c.id));
      const removed = (tournament.settings.categories ?? []).filter(
        (c) => !keptIds.has(c.id),
      );
      if (removed.length > 0) {
        const players = await ctx.db
          .query("players")
          .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
          .collect();
        for (const category of removed) {
          const inUse = players.filter((p) => p.categoryId === category.id);
          if (inUse.length > 0) {
            throw new ConvexError(
              `${inUse.length} player${inUse.length === 1 ? " is" : "s are"} still in ${category.name}. Move them to another category first.`,
            );
          }
        }
      }

      // Keep the stored bid timer if the caller didn't send one.
      nextSettings = {
        ...args.settings,
        bidTimerSeconds:
          args.settings.bidTimerSeconds ??
          tournament.settings.bidTimerSeconds ??
          DEFAULT_BID_TIMER_SECONDS,
        footerText,
        bidMode,
        categories,
        incrementSlabs,
        presentationOrder:
          args.settings.presentationOrder ??
          tournament.settings.presentationOrder,
        squadRules,
        registrationOpen,
        registrationFee,
        coupleRegistrationFee,
        paymentQrUrl,
        format,
      };
    }

    // Base purse is denormalized onto each team's purse. When it changes,
    // propagate it so the new value is reflected everywhere in the tournament.
    // Only couple tournaments have per-team purses (teams:setTeamPurses), so
    // switching to standard puts every team back on the base purse.
    // Settings are only editable while the auction isn't running, but sales
    // can still exist (corrections are allowed in a waiting room), so a new
    // purse below a team's spend is refused rather than clamped: clamping
    // would break purseRemaining + purseSpent == teamPurseTotal.
    const newBasePurse = nextSettings?.basePurse ?? tournament.settings.basePurse;
    const dropOwnPurses = formatChanged && format !== "couple";
    if (newBasePurse !== tournament.settings.basePurse || dropOwnPurses) {
      const teams = (
        await ctx.db
          .query("teams")
          .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
          .collect()
      ).map((team) => {
        const purse = dropOwnPurses ? undefined : team.purse;
        return { team, purse, total: teamPurseTotal(newBasePurse, { ...team, purse }) };
      });
      const overspent = teams.find(({ team, total }) => team.purseSpent > total);
      if (overspent) {
        throw new ConvexError(
          `${overspent.team.name} has already spent ${formatPrice(overspent.team.purseSpent)}, more than the new purse of ${formatPrice(overspent.total)}. Correct their sales first.`,
        );
      }
      for (const { team, purse, total } of teams) {
        const purseRemaining = total - team.purseSpent;
        await ctx.db.patch(team._id, { purse, purseRemaining, updatedAt: Date.now() });
        if (purse !== team.purse) {
          await logAdminAction(ctx, {
            userId: admin._id,
            userEmail: admin.email,
            action: "set_team_purse",
            targetType: "team",
            targetId: team._id,
            previousData: { purse: team.purse, purseRemaining: team.purseRemaining },
            newData: { purse: null, purseRemaining, reason: "Switched to a standard tournament" },
            tournamentId: args.id,
          });
        }
      }
    }

    const { id, settings: _settings, sponsors: _sponsors, organizationLogoUrl, ...rest } = args;
    // oneRegistrationPerDevice and qrPaymentOnly are set only by their own
    // audit-logged mutations; the settings modal never sends them, so keep
    // the stored values. Removing the QR turns QR-only off, so adding a QR
    // later doesn't bring it back without the owner choosing it again.
    const savedSettings = nextSettings
      ? {
          ...nextSettings,
          oneRegistrationPerDevice: tournament.settings.oneRegistrationPerDevice,
          qrPaymentOnly: nextSettings.paymentQrUrl ? tournament.settings.qrPaymentOnly : undefined,
        }
      : undefined;

    await ctx.db.patch(id, {
      ...rest,
      // "" clears it (patching undefined removes the field).
      ...(organizationLogoUrl !== undefined ? { organizationLogoUrl: organizationLogoUrl || undefined } : {}),
      ...(args.sponsors !== undefined ? { sponsors } : {}),
      ...(savedSettings ? { settings: savedSettings } : {}),
      updatedAt: Date.now(),
    });

    // Base prices (tournament or category) feed minPendingBasePrice, the
    // squad reserve. Cheap no-op when nothing count-relevant changed.
    if (nextSettings) await syncTournamentAuctionCounts(ctx, id);

    // Audit only what actually changed (a base purse change moves every
    // team's purse, so it must be on record).
    const before: Record<string, unknown> = { ...tournament.settings };
    const after: Record<string, unknown> = { ...(savedSettings ?? tournament.settings) };
    for (const key of ["name", "description", "logoUrl", "status"] as const) {
      before[key] = tournament[key];
      after[key] = rest[key] ?? tournament[key];
    }
    before.organizationLogoUrl = tournament.organizationLogoUrl;
    after.organizationLogoUrl = organizationLogoUrl === undefined ? tournament.organizationLogoUrl : organizationLogoUrl || undefined;
    before.sponsors = tournament.sponsors;
    after.sponsors = sponsors;
    const changed = Object.keys({ ...before, ...after }).filter(
      (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
    );
    if (changed.length > 0) {
      await logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "update_tournament",
        targetType: "tournament",
        targetId: id,
        previousData: Object.fromEntries(changed.map((k) => [k, before[k]])),
        newData: Object.fromEntries(changed.map((k) => [k, after[k]])),
        tournamentId: id,
      });
    }

    return { success: true };
  },
});

// Toggle a tournament's visibility. Deactivated tournaments are hidden from
// non-admin listings and cannot be opened by non-admins (see getById / listAll).
/**
 * Make registration free (0) or set its fee in whole rupees. Owners only.
 * `coupleFee` is a couple tournament's fee for a couple entry (`fee` is then
 * the solo fee); omitted keeps the stored one. `qrOnly` makes registrants pay
 * by the payment QR (no "pay in person"); it needs a fee and a QR, omitted
 * keeps the stored value, and making registration free clears it.
 * Registrations already submitted keep the fee they were given. Not a locked
 * setting: it can change while the auction is live.
 */
export const setRegistrationFee = mutation({
  args: { tournamentId: v.id("tournaments"), fee: v.number(), coupleFee: v.optional(v.number()), qrOnly: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const owner = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    if (tournament.status === "completed") throw new ConvexError("This tournament is completed, so its registration can't change.");
    const feeError = validateRegistrationFee(args.fee) ?? validateRegistrationFee(args.coupleFee, "Couple registration fee");
    if (feeError) throw new ConvexError(feeError);
    const previous = tournament.settings.registrationFee ?? 0;
    const previousCouple = tournament.settings.coupleRegistrationFee;
    const coupleFee = args.coupleFee ?? previousCouple;
    const nextFees = { ...tournament.settings, registrationFee: args.fee, coupleRegistrationFee: coupleFee };
    const free = registrationFeeFor(nextFees, false) === 0 && registrationFeeFor(nextFees, true) === 0;
    if (args.qrOnly === true) {
      if (free) throw new ConvexError("Set a registration fee to take it by QR only.");
      if (!tournament.settings.paymentQrUrl) throw new ConvexError("Add a payment QR in Settings before taking the fee by QR only.");
    }
    const previousQrOnly = tournament.settings.qrPaymentOnly === true;
    // Stored only when on (patching undefined removes the field).
    const qrOnly = !free && (args.qrOnly ?? previousQrOnly) ? true : undefined;
    if (previous === args.fee && previousCouple === coupleFee && previousQrOnly === (qrOnly === true)) return { success: true };
    await ctx.db.patch(args.tournamentId, {
      settings: { ...tournament.settings, registrationFee: args.fee, coupleRegistrationFee: coupleFee, qrPaymentOnly: qrOnly },
      updatedAt: Date.now(),
    });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "set_registration_fee",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: { registrationFee: previous, coupleRegistrationFee: previousCouple, qrPaymentOnly: previousQrOnly },
      newData: { registrationFee: args.fee, coupleRegistrationFee: coupleFee, qrPaymentOnly: qrOnly === true },
      tournamentId: args.tournamentId,
    });
    return { success: true };
  },
});

/**
 * Set or clear when the auction starts (ms since epoch). The "registration
 * approved" WhatsApp message tells players this time; null clears it.
 */
export const setAuctionTime = mutation({
  args: { tournamentId: v.id("tournaments"), auctionAt: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const owner = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    if (tournament.status === "completed") throw new ConvexError("This tournament is completed, so its auction time can't change.");
    if (args.auctionAt !== null && (!Number.isSafeInteger(args.auctionAt) || args.auctionAt < 0)) {
      throw new ConvexError("Choose a valid auction date and time.");
    }
    const previous = tournament.auctionAt ?? null;
    if (previous === args.auctionAt) return { success: true };
    await ctx.db.patch(args.tournamentId, { auctionAt: args.auctionAt ?? undefined, updatedAt: Date.now() });
    await scheduleAuctionReminder(ctx, { ...tournament, auctionAt: args.auctionAt ?? undefined });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "set_auction_time",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: { auctionAt: previous },
      newData: { auctionAt: args.auctionAt },
      tournamentId: args.tournamentId,
    });
    return { success: true };
  },
});

/**
 * Switch the auction-day WhatsApp reminder off or back on (on by default).
 * Back on schedules it again for the current auction time.
 */
export const setAuctionReminder = mutation({
  args: { tournamentId: v.id("tournaments"), enabled: v.boolean() },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const owner = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    const previous = tournament.auctionReminderOff !== true;
    if (previous === args.enabled) return { success: true };
    await ctx.db.patch(args.tournamentId, { auctionReminderOff: args.enabled ? undefined : true, updatedAt: Date.now() });
    if (args.enabled) await scheduleAuctionReminder(ctx, { ...tournament, auctionReminderOff: undefined });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "set_auction_reminder",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: { enabled: previous },
      newData: { enabled: args.enabled },
      tournamentId: args.tournamentId,
    });
    return { success: true };
  },
});

/**
 * Allow one registration per device (browser) on the public form, or not.
 * Owners only, like the fee. Not locked while live. Off by default, so
 * captains and parents can still register several players from one phone.
 */
export const setOneRegistrationPerDevice = mutation({
  args: { tournamentId: v.id("tournaments"), enabled: v.boolean() },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const owner = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);
    if (tournament.status === "completed") throw new ConvexError("This tournament is completed, so its registration can't change.");
    const previous = tournament.settings.oneRegistrationPerDevice === true;
    if (previous === args.enabled) return { success: true };
    await ctx.db.patch(args.tournamentId, {
      settings: { ...tournament.settings, oneRegistrationPerDevice: args.enabled },
      updatedAt: Date.now(),
    });
    await logAdminAction(ctx, {
      userId: owner._id,
      userEmail: owner.email,
      action: "set_one_registration_per_device",
      targetType: "tournament",
      targetId: args.tournamentId,
      previousData: { oneRegistrationPerDevice: previous },
      newData: { oneRegistrationPerDevice: args.enabled },
      tournamentId: args.tournamentId,
    });
    return { success: true };
  },
});

export const setActive = mutation({
  args: {
    id: v.id("tournaments"),
    isActive: v.boolean(),
  },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.id);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.id, OWNER_ONLY);

    const previous = tournament.isActive !== false; // legacy undefined = active
    if (previous === args.isActive) {
      return { success: true };
    }

    await ctx.db.patch(args.id, {
      isActive: args.isActive,
      updatedAt: Date.now(),
    });
    // The hot viewer query reads only the room, so it carries the flag.
    const rooms = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
      .collect();
    await Promise.all(
      rooms.map((room) =>
        ctx.db.patch(room._id, { tournamentHidden: args.isActive ? undefined : true }),
      ),
    );

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: args.isActive ? "activate_tournament" : "deactivate_tournament",
      targetType: "tournament",
      targetId: args.id,
      previousData: { isActive: previous },
      newData: { isActive: args.isActive },
      tournamentId: args.id,
    });

    return { success: true };
  },
});

/**
 * Delete a tournament and everything under it. Never while its auction is
 * live or paused, only with the tournament name typed, and always after a
 * snapshot (AUDIT 2026-10 P1-5). Payment records stay: paymentOrders and any
 * registration with a payment reference. That snapshot, those registrations
 * and every stored file are purged after RETENTION_MS (convex/fileCleanup.ts).
 */
export const deleteTournament = mutation({
  args: { id: v.id("tournaments"), confirmName: v.string() },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.id);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.id, OWNER_ONLY);

    // Fetch all related data in parallel
    const [teams, players, auctionRooms, groupDraws, staff, registrations, registrationOrders, formVersions, teamRequests, notifications, emails, linkNames] = await Promise.all([
      ctx.db
        .query("teams")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("players")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("auctionRooms")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("groupDraws")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("tournamentStaff")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect()
        .then(async (rows) => [
          ...rows,
          // Pending staff invites go with the staff rows.
          ...(await ctx.db
            .query("staffInvites")
            .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
            .collect()),
        ]),
      ctx.db
        .query("registrations")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("registrationOrders")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("registrationFormVersions")
        .withIndex("by_tournament_version", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("teamRequests")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("notifications")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("emails")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
      ctx.db
        .query("tournamentSlugs")
        .withIndex("by_tournament", (q) => q.eq("tournamentId", args.id))
        .collect(),
    ]);

    if (auctionRooms.some((r) => r.status === "live" || r.status === "paused")) {
      throw new ConvexError("Can't delete a tournament while the auction is running. Restart or finish it first.");
    }
    if (!confirmsTournamentName(args.confirmName, tournament.name)) {
      throw new ConvexError(`Type the tournament name (${tournament.name}) to confirm the delete`);
    }
    // Fetch bids and events for all auction rooms in a single parallel batch
    // (avoids a sequential loop of round-trips per room).
    const roomRelated = await Promise.all(
      auctionRooms.map((room) =>
        Promise.all([
          ctx.db
            .query("bids")
            .withIndex("by_auction_room", (q) =>
              q.eq("auctionRoomId", room._id),
            )
            .collect(),
          ctx.db
            .query("auctionEvents")
            .withIndex("by_room_timestamp", (q) =>
              q.eq("auctionRoomId", room._id),
            )
            .collect(),
          ctx.db
            .query("liveBids")
            .withIndex("by_room", (q) => q.eq("auctionRoomId", room._id))
            .collect(),
          ctx.db
            .query("bidRequests")
            .withIndex("by_room_player_status", (q) => q.eq("auctionRoomId", room._id))
            .collect(),
          ctx.db
            .query("bidRequestsSeen")
            .withIndex("by_room_key", (q) => q.eq("auctionRoomId", room._id))
            .collect(),
          ctx.db
            .query("presence")
            .withIndex("by_room", (q) => q.eq("auctionRoomId", room._id))
            .collect(),
        ]),
      ),
    );
    const teamRelated = await Promise.all(
      teams.map((team) =>
        Promise.all([
          ctx.db.query("teamMembers").withIndex("by_team", (q) => q.eq("teamId", team._id)).collect(),
          ctx.db.query("teamInvites").withIndex("by_team", (q) => q.eq("teamId", team._id)).collect(),
        ]),
      ),
    );

    // Refuse before the snapshot rather than fail part-way (PERF-004).
    assertFitsOneTransaction(
      [teams, players, auctionRooms, groupDraws, staff, registrations, registrationOrders, formVersions, teamRequests, notifications, emails, linkNames]
        .reduce((n, rows) => n + rows.length, 0) +
        roomRelated.flat(2).length +
        teamRelated.flat(2).length,
      "delete",
    );
    const snapshotId = await takeSnapshot(ctx, args.id, "before delete_tournament", admin._id);

    // Helper: delete a chunk at a time so only one chunk of writes is in
    // flight at once. The delete is still one transaction: it commits whole or
    // not at all, within Convex's per-transaction limits (AUDIT 2026-11 PERF-004).
    const deleteInChunks = (docs: { _id: Parameters<typeof ctx.db.delete>[0] }[]) =>
      inChunks(docs.map((doc) => () => ctx.db.delete(doc._id)));

    // Audit before deleting (the log row outlives the tournament).
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "delete_tournament",
      targetType: "tournament",
      targetId: args.id,
      previousData: {
        name: tournament.name,
        teams: teams.length,
        players: players.length,
        auctionRooms: auctionRooms.length,
      },
      newData: { snapshotId },
      tournamentId: args.id,
    });

    // Delete deepest children first so a mid-flight failure never leaves
    // dangling references pointing at already-deleted parents.

    // 1. Room-level children: bids, events, liveBids
    const allBids = roomRelated.flatMap(([bids]) => bids);
    const allEvents = roomRelated.flatMap(([, events]) => events);
    const allLiveBids = roomRelated.flatMap(([, , liveBids]) => liveBids);
    await deleteInChunks(allBids);
    await deleteInChunks(allEvents);
    await deleteInChunks(allLiveBids);
    await deleteInChunks(roomRelated.flatMap(([, , , requests]) => requests));
    await deleteInChunks(roomRelated.flatMap(([, , , , seen]) => seen));
    await deleteInChunks(roomRelated.flatMap(([, , , , , presence]) => presence));
    await deleteInChunks(teamRelated.flatMap(([members, invites]) => [...members, ...invites]));
    await deleteInChunks(staff);
    // Keep registrations that carry a payment reference (refund trail) until
    // the purge.
    await deleteInChunks(registrations.filter((r) => !r.paymentRef));
    await deleteInChunks(registrationOrders.filter((o) => o.status !== "paid"));
    await deleteInChunks(formVersions);
    await deleteInChunks(teamRequests);
    await deleteInChunks(notifications); // they hold phone numbers
    await deleteInChunks(emails); // and these, email addresses
    await deleteInChunks(linkNames); // its link names become free again

    // 2. Mid-level: group draws, players, teams, auction rooms
    await deleteInChunks(groupDraws);
    await deleteInChunks(players);
    await deleteInChunks(teams);
    await deleteInChunks(auctionRooms);

    // 3. Tournament itself. Its files (logo, sponsors, QR, team logos, photos,
    // payment screenshots, form uploads) are queued for deletion, after the
    // retention period, with the snapshot and the kept registrations.
    await scheduleTournamentPurge(ctx, {
      tournament,
      rows: [teams, players, registrations, teamRequests],
      userId: admin._id,
    });
    await ctx.db.delete(args.id);

    return { success: true };
  },
});
