// lib/tournamentLinkRouting.ts - Readable tournament links in the address bar.
//
// /register/<name>, /results/<name>, /tournament/<name>/… and /auction/<name>/…
// open the page for the id behind the name (a rewrite: the address bar keeps
// the name). The id, an earlier name or the name in other capitals forwards
// to the current name. proxy.ts runs this on every request; the names live in
// convex/tournamentLinks.ts.

export type LinkKind = "tournament" | "auction";

/**
 * What a URL segment stands for: `id` is the tournament id (the auction room
 * id for "auction", null while there is no room yet) and `slug` the current
 * link name (null for a tournament that has none yet). Null when no
 * tournament has that name or id; undefined when the lookup itself failed.
 */
export type LinkResolution = { id: string | null; slug: string | null } | null;
export type LinkResolver = (kind: LinkKind, ref: string) => Promise<LinkResolution | undefined>;

export type LinkRoute = { type: "rewrite" | "redirect"; pathname: string };

const LINK_PATH = /^\/(register|results|tournament|auction)\/([^/]+)(\/.*)?$/;
/** Fixed pages under the same prefixes (also reserved in convex/tournamentLinks.ts). */
const FIXED_PAGES = new Set(["create", "waiting"]);

export async function routeTournamentLink(pathname: string, resolve: LinkResolver): Promise<LinkRoute | null> {
  const match = LINK_PATH.exec(pathname);
  if (!match) return null;
  const [, prefix, raw, rest = ""] = match;
  let segment: string;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (FIXED_PAGES.has(segment)) return null;

  const resolved = await resolve(prefix === "auction" ? "auction" : "tournament", segment);
  if (resolved === undefined) return null; // couldn't check: let the page try
  if (resolved === null) return { type: "rewrite", pathname: "/link-not-found" };
  if (resolved.slug && segment !== resolved.slug) {
    return { type: "redirect", pathname: `/${prefix}/${resolved.slug}${rest}` };
  }
  if (resolved.id && segment !== resolved.id) {
    return { type: "rewrite", pathname: `/${prefix}/${resolved.id}${rest}` };
  }
  // A tournament whose auction room doesn't exist yet (app/(app)/auction/waiting).
  if (prefix === "auction" && !resolved.id && resolved.slug && !rest) {
    return { type: "rewrite", pathname: "/auction/waiting" };
  }
  return null;
}

/**
 * The tournament part of the address bar for `prefix` (a link name, or an id
 * for a tournament without one), e.g. "ipl-2027" for /tournament/ipl-2027/teams.
 * Pages build their share links and in-page links from it.
 */
export function linkSegment(pathname: string | null, prefix: "register" | "results" | "tournament" | "auction"): string | null {
  if (!pathname) return null;
  const match = LINK_PATH.exec(pathname);
  return match && match[1] === prefix ? match[2] : null;
}
