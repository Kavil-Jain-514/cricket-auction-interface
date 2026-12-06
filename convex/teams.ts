import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import {
  getCurrentUser,
  getTournamentRole,
  isHiddenFrom,
  isTournamentStaff,
  logAdminAction,
  OWNER_ONLY,
  requireTournamentRole,
} from "./auth";
import { assertTeamCapacity } from "./plans";
import { syncTournamentAuctionCounts } from "./auctionCounts";
import { auctionHasStarted } from "./auctionLifecycle";
import { deleteTeamMembershipData, findOwnerMembership } from "./members";
import { Doc, Id } from "./_generated/dataModel";
import { toPublicPlayer } from "./projections";
import { MAX_BASE_PURSE, validateOwnerName, validateTeamColours, validateTeamName } from "./validation";
import { formatPrice, isWholeRupees, teamPurseTotal } from "./bidRules";
import { assertImageUrl, isAllowedPlayerPhoto } from "./uploads";

const LOGO_MESSAGE = "Upload the logo with the form's upload button";
const CAPTAIN_PHOTO_MESSAGE = "Upload the captain's photo with the upload button";

export const TEAM_LOCKED_MESSAGE =
  "Team details are locked because the auction has started. Ask the organiser if something needs to change.";

/** Captain fields on teams:update. The captain is the organiser's call. */
const CAPTAIN_ARGS = ["captainPlayerId", "captainName", "captainPhotoUrl", "captainAge", "captainRole", "captainHand"] as const;

/**
 * Who may edit this team: the tournament's owner or a super-admin (any
 * field, any time before completion), or the team's own owner member (its
 * details, until the auction starts). Anyone else gets requireTournamentRole's
 * refusal.
 */
async function requireTeamEditor(
  ctx: MutationCtx,
  team: Doc<"teams">,
): Promise<{ user: Doc<"users">; isTeamOwner: boolean }> {
  const user = await getCurrentUser(ctx);
  if (user) {
    const role = await getTournamentRole(ctx, team.tournamentId, user);
    if (role === "owner" || role === "super_admin") return { user, isTeamOwner: false };
    const membership = await findOwnerMembership(ctx, user._id, team.tournamentId);
    if (membership?.teamId === team._id) return { user, isTeamOwner: true };
  }
  return { user: await requireTournamentRole(ctx, team.tournamentId, OWNER_ONLY), isTeamOwner: false };
}

/**
 * Denormalize captain display fields from a player doc so existing UI and
 * PDF exports keep working unchanged when the captain is picked from players.
 */
function deriveCaptainFields(player: Doc<"players">) {
  const primaryRole = Array.isArray(player.role) ? player.role[0] : player.role;
  let captainRole: "Batter" | "Bowler" | "All-Rounder" | undefined;
  if (
    primaryRole === "Batter" ||
    primaryRole === "Bowler" ||
    primaryRole === "All-Rounder"
  ) {
    captainRole = primaryRole;
  } else if (primaryRole === "All Rounder") {
    captainRole = "All-Rounder";
  }
  // Other roles (e.g. Wicket Keeper) have no captainRole equivalent
  return {
    captainName: player.name,
    captainPhotoUrl: player.photoUrl,
    captainAge: player.age,
    captainRole,
    captainHand: player.battingBowlingHand.includes("Right")
      ? ("Right" as const)
      : ("Left" as const),
  };
}

/** Team names are unique per tournament, ignoring case and outer spaces. */
function isDuplicateTeamName(
  teams: Doc<"teams">[],
  name: string,
  exceptId?: Doc<"teams">["_id"],
): boolean {
  const wanted = name.trim().toLowerCase();
  return teams.some(
    (t) => t._id !== exceptId && t.name.trim().toLowerCase() === wanted,
  );
}

type NewTeamFields = {
  name: string;
  ownerName: string;
  sponsorName?: string;
  logoUrl?: string;
  colorPrimary: string;
  colorSecondary: string;
  captainPlayerId?: Id<"players">;
  captainName?: string;
  captainPhotoUrl?: string;
  captainAge?: number;
  captainRole?: Doc<"teams">["captainRole"];
  captainHand?: Doc<"teams">["captainHand"];
};

/**
 * Validate and insert one team with a full purse: the shared name rules, a
 * unique name, the plan's team limit and a free captain. Callers check
 * access and write the audit row. Used by create and teamRequests:approve.
 */
export async function insertValidatedTeam(
  ctx: MutationCtx,
  tournament: Doc<"tournaments">,
  fields: NewTeamFields,
): Promise<Id<"teams">> {
  // Validation (shared with update — convex/validation.ts)
  const error =
    validateTeamName(fields.name) ?? validateOwnerName(fields.ownerName);
  if (error) throw new ConvexError(error);
  assertImageUrl(fields.logoUrl, LOGO_MESSAGE);
  assertImageUrl(fields.captainPhotoUrl, CAPTAIN_PHOTO_MESSAGE, { allowed: isAllowedPlayerPhoto });

  // Check for duplicate team name in tournament
  const existingTeams = await ctx.db
    .query("teams")
    .withIndex("by_tournament", (q) => q.eq("tournamentId", tournament._id))
    .collect();

  if (isDuplicateTeamName(existingTeams, fields.name)) {
    throw new ConvexError(`Team "${fields.name}" already exists in this tournament`);
  }
  assertTeamCapacity(tournament, existingTeams.length);

  // Captain chosen from players: validate and derive display fields
  let captainFields = {
    captainName: fields.captainName,
    captainPhotoUrl: fields.captainPhotoUrl,
    captainAge: fields.captainAge,
    captainRole: fields.captainRole,
    captainHand: fields.captainHand,
  };
  if (fields.captainPlayerId) {
    const captain = await ctx.db.get(fields.captainPlayerId);
    if (!captain) throw new ConvexError("Selected captain player not found");
    if (captain.tournamentId !== tournament._id) {
      throw new ConvexError("Captain must be a player in this tournament");
    }
    if (existingTeams.some((t) => t.captainPlayerId === fields.captainPlayerId)) {
      throw new ConvexError(`${captain.name} is already the captain of another team`);
    }
    captainFields = deriveCaptainFields(captain);
  }

  return await ctx.db.insert("teams", {
    tournamentId: tournament._id,
    name: fields.name,
    ownerName: fields.ownerName,
    sponsorName: fields.sponsorName,
    logoUrl: fields.logoUrl,
    colorPrimary: fields.colorPrimary,
    colorSecondary: fields.colorSecondary,
    captainPlayerId: fields.captainPlayerId,
    ...captainFields,
    purseRemaining: tournament.settings.basePurse,
    purseSpent: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export const create = mutation({
  args: {
    tournamentId: v.id("tournaments"),
    name: v.string(),
    ownerName: v.string(),
    sponsorName: v.optional(v.string()),
    logoUrl: v.optional(v.string()),
    colorPrimary: v.string(),
    colorSecondary: v.string(),
    // Captain details
    captainPlayerId: v.optional(v.id("players")),
    captainName: v.optional(v.string()),
    captainPhotoUrl: v.optional(v.string()),
    captainAge: v.optional(v.number()),
    captainRole: v.optional(
      v.union(
        v.literal("Batter"),
        v.literal("Bowler"),
        v.literal("All-Rounder"),
      ),
    ),
    captainHand: v.optional(v.union(v.literal("Right"), v.literal("Left"))),
  },
  handler: async (ctx, args) => {
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const { tournamentId: _tournamentId, ...fields } = args;
    const teamId = await insertValidatedTeam(ctx, tournament, fields);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "create_team",
      targetType: "team",
      targetId: teamId,
      newData: {
        name: args.name,
        ownerName: args.ownerName,
        captainPlayerId: args.captainPlayerId,
      },
      tournamentId: args.tournamentId,
    });

    return teamId;
  },
});

export const listByTournament = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) return [];

    // Deactivated tournaments are hidden from everyone but its staff.
    if (await isHiddenFrom(ctx, tournament)) {
      return [];
    }

    return await ctx.db
      .query("teams")
      .withIndex("by_tournament", (q) =>
        q.eq("tournamentId", args.tournamentId),
      )
      .collect();
  },
});

/**
 * The caller's own team in this tournament (they are its owner member) and
 * whether its details are locked, or null. Per-viewer: only team owners'
 * dashboards subscribe, never the shared auction screens.
 */
export const getMine = query({
  args: { tournamentId: v.id("tournaments") },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    const membership = await findOwnerMembership(ctx, user._id, args.tournamentId);
    if (!membership) return null;
    const team = await ctx.db.get(membership.teamId);
    if (!team) return null;
    return { team, editLocked: await auctionHasStarted(ctx, args.tournamentId) };
  },
});

export const getWithPlayers = query({
  args: { id: v.id("teams") },
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.id);
    if (!team) return null;

    // Phone numbers are for this tournament's staff; strip them for everyone else.
    const admin = await isTournamentStaff(ctx, team.tournamentId);
    // Deactivated tournaments are hidden from everyone but its staff.
    const tournament = await ctx.db.get(team.tournamentId);
    if (tournament?.isActive === false && !admin) return null;

    const players = await ctx.db
      .query("players")
      .withIndex("by_team", (q) => q.eq("teamId", args.id))
      .collect();

    return {
      ...team,
      players: admin ? players : players.map(toPublicPlayer),
    };
  },
});

export const update = mutation({
  args: {
    id: v.id("teams"),
    name: v.optional(v.string()),
    ownerName: v.optional(v.string()),
    sponsorName: v.optional(v.string()),
    logoUrl: v.optional(v.string()),
    colorPrimary: v.optional(v.string()),
    colorSecondary: v.optional(v.string()),
    // Captain details
    // null explicitly clears the player link; undefined leaves it unchanged
    captainPlayerId: v.optional(v.union(v.id("players"), v.null())),
    captainName: v.optional(v.string()),
    captainPhotoUrl: v.optional(v.string()),
    captainAge: v.optional(v.number()),
    captainRole: v.optional(
      v.union(
        v.literal("Batter"),
        v.literal("Bowler"),
        v.literal("All-Rounder"),
      ),
    ),
    captainHand: v.optional(v.union(v.literal("Right"), v.literal("Left"))),
  },
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.id);
    if (!team) throw new ConvexError("Team not found");
    const { user: admin, isTeamOwner } = await requireTeamEditor(ctx, team);

    // Check if tournament exists
    const tournament = await ctx.db.get(team.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    // Cannot edit completed tournament teams
    if (tournament.status === "completed") {
      throw new ConvexError("Cannot edit team after tournament is completed");
    }

    if (isTeamOwner) {
      if (CAPTAIN_ARGS.some((key) => args[key] !== undefined)) {
        throw new ConvexError("Only the organiser can change the captain");
      }
      // Read in this transaction: a save racing auctions:startAuction
      // conflicts with it, is retried, and is then refused here.
      if (await auctionHasStarted(ctx, team.tournamentId)) throw new ConvexError(TEAM_LOCKED_MESSAGE);
      // The checks teamRequests:submit applies to what owners send.
      const ownerError = validateTeamColours(
        args.colorPrimary ?? team.colorPrimary,
        args.colorSecondary ?? team.colorSecondary,
      );
      if (ownerError) throw new ConvexError(ownerError);
    }
    // Everyone, owner member or organiser: our uploads only, unless unchanged.
    assertImageUrl(args.logoUrl, LOGO_MESSAGE, { previous: team.logoUrl });
    assertImageUrl(args.captainPhotoUrl, CAPTAIN_PHOTO_MESSAGE, {
      previous: team.captainPhotoUrl,
      allowed: isAllowedPlayerPhoto,
    });

    const fieldError =
      (args.name !== undefined ? validateTeamName(args.name) : null) ??
      (args.ownerName !== undefined ? validateOwnerName(args.ownerName) : null);
    if (fieldError) throw new ConvexError(fieldError);

    const { id, captainPlayerId, ...updates } = args;
    const patch: Partial<Doc<"teams">> = {
      ...updates,
      updatedAt: Date.now(),
    };

    const otherTeams =
      args.name !== undefined || captainPlayerId
        ? await ctx.db
            .query("teams")
            .withIndex("by_tournament", (q) =>
              q.eq("tournamentId", team.tournamentId),
            )
            .collect()
        : [];

    if (
      args.name !== undefined &&
      args.name.trim().toLowerCase() !== team.name.trim().toLowerCase() &&
      isDuplicateTeamName(otherTeams, args.name, team._id)
    ) {
      throw new ConvexError(`Team "${args.name}" already exists in this tournament`);
    }

    if (captainPlayerId === null) {
      // Explicitly unlink the player; manual captain fields (if any) still apply
      patch.captainPlayerId = undefined;
    } else if (captainPlayerId !== undefined) {
      const captain = await ctx.db.get(captainPlayerId);
      if (!captain) throw new ConvexError("Selected captain player not found");
      if (captain.tournamentId !== team.tournamentId) {
        throw new ConvexError("Captain must be a player in this tournament");
      }
      if (
        otherTeams.some(
          (t) => t._id !== team._id && t.captainPlayerId === captainPlayerId,
        )
      ) {
        throw new ConvexError(
          `${captain.name} is already the captain of another team`,
        );
      }
      patch.captainPlayerId = captainPlayerId;
      Object.assign(patch, deriveCaptainFields(captain));
    }

    await ctx.db.patch(id, patch);

    const { updatedAt: _updatedAt, ...changed } = patch;
    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "update_team",
      targetType: "team",
      targetId: id,
      previousData: Object.fromEntries(
        Object.keys(changed).map((k) => [k, team[k as keyof typeof team]]),
      ),
      newData: changed,
      tournamentId: team.tournamentId,
    });

    return { success: true };
  },
});

/**
 * Couple tournaments: give teams their own purse in place of the base purse
 * (null puts a team back on the base purse). All or nothing. Like the base
 * purse, locked while the auction is running and never below what a team has
 * already spent; purseRemaining moves so remaining + spent stays the total.
 */
export const setTeamPurses = mutation({
  args: {
    tournamentId: v.id("tournaments"),
    purses: v.array(
      v.object({
        teamId: v.id("teams"),
        purse: v.union(v.number(), v.null()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const tournament = await ctx.db.get(args.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");
    const admin = await requireTournamentRole(ctx, args.tournamentId, OWNER_ONLY);

    if (tournament.settings.format !== "couple") {
      throw new ConvexError("Different team purses are only for couple tournaments");
    }
    const rooms = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", args.tournamentId))
      .collect();
    if (rooms.some((r) => r.status === "live" || r.status === "paused")) {
      throw new ConvexError(
        "Team purses are locked while the auction is running. Restart the auction to change them.",
      );
    }

    const basePurse = tournament.settings.basePurse;
    const changes: Array<{ team: Doc<"teams">; purse: number | undefined }> = [];
    const seen = new Set<Id<"teams">>();
    for (const entry of args.purses) {
      if (seen.has(entry.teamId)) throw new ConvexError("Each team can be listed once");
      seen.add(entry.teamId);
      const team = await ctx.db.get(entry.teamId);
      if (!team || team.tournamentId !== args.tournamentId) {
        throw new ConvexError("That team is not in this tournament");
      }
      if (entry.purse !== null) {
        if (!isWholeRupees(entry.purse) || entry.purse <= 0) {
          throw new ConvexError(`A team purse must be a whole number of rupees above ₹0 (${team.name})`);
        }
        if (entry.purse > MAX_BASE_PURSE) {
          throw new ConvexError(`A team purse can be at most ${formatPrice(MAX_BASE_PURSE)} (${team.name})`);
        }
      }
      const purse = entry.purse ?? undefined;
      const total = teamPurseTotal(basePurse, { ...team, purse });
      if (team.purseSpent > total) {
        throw new ConvexError(
          `${team.name} has already spent ${formatPrice(team.purseSpent)}, more than a purse of ${formatPrice(total)}. Correct their sales first.`,
        );
      }
      if (purse !== team.purse) changes.push({ team, purse });
    }

    const now = Date.now();
    for (const { team, purse } of changes) {
      const purseRemaining = teamPurseTotal(basePurse, { ...team, purse }) - team.purseSpent;
      await ctx.db.patch(team._id, { purse, purseRemaining, updatedAt: now });
      await logAdminAction(ctx, {
        userId: admin._id,
        userEmail: admin.email,
        action: "set_team_purse",
        targetType: "team",
        targetId: team._id,
        previousData: { purse: team.purse ?? null, purseRemaining: team.purseRemaining },
        newData: { purse: purse ?? null, purseRemaining },
        tournamentId: args.tournamentId,
      });
    }

    return { success: true, changed: changes.length };
  },
});

export const deleteTeam = mutation({
  args: { id: v.id("teams") },
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.id);
    if (!team) throw new ConvexError("Team not found");
    const admin = await requireTournamentRole(ctx, team.tournamentId, OWNER_ONLY);

    // Check if tournament exists
    const tournament = await ctx.db.get(team.tournamentId);
    if (!tournament) throw new ConvexError("Tournament not found");

    // Cannot delete from completed tournament
    if (tournament.status === "completed") {
      throw new ConvexError("Cannot delete team after tournament is completed");
    }

    // Deleting a team mid-auction can corrupt in-flight state: if this team
    // holds the current leading bid, finalizePlayerSale would later fail
    // trying to resolve a winning team that no longer exists, and releasing
    // this team's sold players back to "pending" would desync live viewers'
    // stats/team lists in real time. A paused auction still has a player on
    // the block, so require the auction be stopped (waiting/completed) first.
    const rooms = await ctx.db
      .query("auctionRooms")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", team.tournamentId))
      .collect();
    if (rooms.some((room) => room.status === "live" || room.status === "paused")) {
      throw new ConvexError(
        "Cannot delete a team while the auction is live or paused — complete or restart the auction first",
      );
    }

    // A locked group draw is final; an unlocked one is reset so it can be
    // re-drawn without a hole where this team was.
    const draw = await ctx.db
      .query("groupDraws")
      .withIndex("by_tournament", (q) => q.eq("tournamentId", team.tournamentId))
      .first();
    if (draw && draw.assignments.some((a) => a.teamId === args.id)) {
      if (draw.status === "locked") {
        throw new ConvexError(
          "Group draw is locked — reset it before deleting a team",
        );
      }
      await ctx.db.delete(draw._id);
    }

    // liveBids has no by_team index; scan each room's bids and drop this team's.
    for (const room of rooms) {
      const roomBids = await ctx.db
        .query("liveBids")
        .withIndex("by_room", (q) => q.eq("auctionRoomId", room._id))
        .collect();
      await Promise.all(
        roomBids
          .filter((bid) => bid.teamId === args.id)
          .map((bid) => ctx.db.delete(bid._id)),
      );
    }

    // Owners, invite links and queued raises all belong to the team.
    await deleteTeamMembershipData(ctx, args.id);

    // Check if team has players - release them first
    const players = await ctx.db
      .query("players")
      .withIndex("by_team", (q) => q.eq("teamId", args.id))
      .collect();

    // Release all players from this team in parallel
    await Promise.all(
      players.map((player) =>
        ctx.db.patch(player._id, {
          teamId: undefined,
          soldPrice: undefined,
          auctionStatus: "pending",
          updatedAt: Date.now(),
        }),
      ),
    );

    await ctx.db.delete(args.id);

    await logAdminAction(ctx, {
      userId: admin._id,
      userEmail: admin.email,
      action: "delete_team",
      targetType: "team",
      targetId: args.id,
      previousData: {
        name: team.name,
        purseRemaining: team.purseRemaining,
        purseSpent: team.purseSpent,
        releasedPlayerIds: players.map((p) => p._id),
      },
      tournamentId: team.tournamentId,
    });

    // Released players went back to "pending" — refresh denormalized counts.
    await syncTournamentAuctionCounts(ctx, team.tournamentId);

    return { success: true, releasedPlayers: players.length };
  },
});
