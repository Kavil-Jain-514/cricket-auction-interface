// lib/tournamentLinkResolver.ts - Looks up tournament link names for proxy.ts.
//
// One Convex query per name, then kept in memory for a minute per server
// instance, so a busy auction link (hundreds of viewers) costs one lookup a
// minute, not one per page load. Unknown names are kept for 10 seconds, so a
// tournament created a moment ago is found quickly. An auction with no room
// yet is never kept: the waiting page reloads the moment the room exists. If
// Convex can't be reached the request goes through unchanged and nothing is
// cached.
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { LinkKind, LinkResolution, LinkResolver } from "./tournamentLinkRouting";

const FOUND_MS = 60_000;
const NOT_FOUND_MS = 10_000;
const MAX_ENTRIES = 1000;

const cache = new Map<string, { value: LinkResolution; expires: number }>();
let client: ConvexHttpClient | null = null;

async function lookUp(kind: LinkKind, ref: string): Promise<LinkResolution> {
  client ??= new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
  if (kind === "auction") {
    const found = await client.query(api.tournamentLinks.resolveAuction, { ref });
    return found && { id: found.roomId, slug: found.slug };
  }
  const found = await client.query(api.tournamentLinks.resolve, { ref });
  return found && { id: found.tournamentId, slug: found.slug };
}

export const resolveTournamentLink: LinkResolver = async (kind, ref) => {
  const key = `${kind}:${ref}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value;
  try {
    const value = await lookUp(kind, ref);
    if (kind === "auction" && value && !value.id) return value;
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { value, expires: now + (value ? FOUND_MS : NOT_FOUND_MS) });
    return value;
  } catch (err) {
    console.error(`[links] couldn't look up ${key}:`, err);
    return undefined;
  }
};
