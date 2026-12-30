// convex/linkNames.ts - Rules for tournament link names (convex/tournamentLinks.ts).
// No server imports, so the settings form checks names with the same rules.

export const LINK_NAME_MIN_LENGTH = 3;
export const LINK_NAME_MAX_LENGTH = 60;
const LINK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Words that are, or may become, fixed pages under these paths (e.g. /auction/create). */
export const RESERVED_LINK_NAMES = new Set(["create", "waiting", "link-not-found", "new", "edit", "settings", "admin", "api", "qr", "overlay"]);

/** A link name from a tournament name: lowercase words joined by hyphens, 3–60 characters. */
export function slugify(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // accents
    .toLowerCase()
    .replace(/['’]/g, "") // "Mumbai's" → "mumbais"
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!words) return "tournament";
  const cut = words.slice(0, LINK_NAME_MAX_LENGTH).replace(/-+$/, "");
  return cut.length < LINK_NAME_MIN_LENGTH ? `${cut}-tournament` : cut;
}

/** Why a link name can't be used, or null when it can. Expects it already lowercased. */
export function validateLinkName(slug: string): string | null {
  if (slug.length < LINK_NAME_MIN_LENGTH || slug.length > LINK_NAME_MAX_LENGTH) return `Use ${LINK_NAME_MIN_LENGTH} to ${LINK_NAME_MAX_LENGTH} characters`;
  if (!LINK_NAME.test(slug)) return "Use lowercase letters, numbers and hyphens only";
  if (RESERVED_LINK_NAMES.has(slug)) return "That link name is reserved";
  return null;
}
