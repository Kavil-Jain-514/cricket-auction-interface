// convex/policy.ts - Account-level permissions (who may do what across the
// platform). Per-tournament access stays in requireTournamentRole (auth.ts);
// these are the rules that depend on how someone signed up. Change a rule
// here and every caller follows.
import type { Doc } from "./_generated/dataModel";

/** What the user said they're here for. "visitor" is the viewer. */
export type Intent = NonNullable<Doc<"users">["accountType"]>;

/** getTournamentRole's result: the caller's access to one tournament. */
export type TournamentAccess = "super_admin" | "owner" | "auctioneer" | "registrar" | null;

/**
 * Whether this access runs the auction (the live console, the bid-request
 * tray, presence as "console"). Registration admins only review
 * registrations, so they don't.
 */
export function runsAuction(access: TournamentAccess): boolean {
  return access === "super_admin" || access === "owner" || access === "auctioneer";
}

export function isSuperAdmin(user: Doc<"users"> | null): boolean {
  return user?.role === "admin";
}

/**
 * The user's chosen intent, or null when they still have to choose. Choices
 * from before organisers existed carry no accountTypeChosenAt, so everyone
 * is asked once more.
 */
export function intentOf(user: Doc<"users"> | null): Intent | null {
  if (!user?.accountType || user.accountTypeChosenAt === undefined) return null;
  return user.accountType;
}

export function canCreateTournament(user: Doc<"users"> | null): boolean {
  return isSuperAdmin(user) || intentOf(user) === "organiser";
}

/** Asking for a team in a tournament (teamRequests:submit). */
export function canRequestTeam(user: Doc<"users"> | null): boolean {
  return intentOf(user) === "team_owner";
}

/**
 * The intent to record when someone claims a team-owner invite: they own a
 * team now, unless they organise (organisers keep that). Null = unchanged.
 */
export function intentAfterClaimingInvite(user: Doc<"users">): Intent | null {
  const current = intentOf(user);
  return current === null || current === "visitor" ? "team_owner" : null;
}

/** Auctioneers run the day; the logo is the owner's call. */
/**
 * Whether this access may undo an approval, which deletes the player it made.
 * Owners always may. A registrar may undo an approval only while the player is
 * as approved: once staff have changed it, deleting it is the owner's call,
 * as players:deletePlayer is.
 */
export function canUnapproveRegistration(
  access: TournamentAccess,
  { changedSinceApproval }: { changedSinceApproval: boolean },
): boolean {
  if (access === "super_admin" || access === "owner") return true;
  return access === "registrar" && !changedSinceApproval;
}

export function canUploadTournamentLogo(access: TournamentAccess): boolean {
  return access === "super_admin" || access === "owner";
}

/** Who is asking to upload: the parts of auth:me and their staff roles. */
export type Uploader = {
  isAdmin: boolean;
  accountType?: Intent;
  canCreateTournament: boolean;
  staffRoles: Array<"owner" | "auctioneer" | "registrar">;
};

/**
 * Which upload folders (lib/cloudinary UPLOAD_FOLDERS keys) someone may write
 * to through /api/upload. Tournament images (logo, sponsors, payment QR) are
 * the owner's; an organiser may upload one while creating a tournament.
 * Team logos also come from team owners requesting a team. Registration
 * admins upload nothing: registrants upload their own files.
 */
export function canUploadToFolder(who: Uploader, folder: string): boolean {
  if (who.isAdmin) return true;
  const isStaff = who.staffRoles.some((r) => r !== "registrar");
  if (folder === "tournaments") return who.canCreateTournament || who.staffRoles.includes("owner");
  if (folder === "teams") return isStaff || who.accountType === "team_owner";
  return isStaff;
}
