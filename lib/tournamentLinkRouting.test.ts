import { describe, expect, test, vi } from "vitest";
import { linkSegment, routeTournamentLink, type LinkResolver } from "./tournamentLinkRouting";

const T_ID = "k5705b23bkk60ddmyyfkb392618hgxna";
const ROOM_ID = "j9705b23bkk60ddmyyfkb392618hroom";

/** ipl-2027 is the current name, summer-cup an earlier one; old-cup has no name yet. */
const resolver: LinkResolver = async (kind, ref) => {
  // Names match in any case, as the server does.
  const tournament = ["ipl-2027", "summer-cup", T_ID].includes(ref.toLowerCase()) ? { id: T_ID, slug: "ipl-2027" } : ref === "old-id" ? { id: "old-id", slug: null } : null;
  if (kind === "tournament") return tournament;
  if (ref === ROOM_ID) return { id: ROOM_ID, slug: "ipl-2027" };
  if (ref === "no-room-cup") return { id: null, slug: "no-room-cup" };
  return tournament ? { id: ROOM_ID, slug: tournament.slug } : null;
};

describe("routeTournamentLink", () => {
  test.each([
    // The current name: show the page for the id, keep the name in the address bar.
    ["/register/ipl-2027", { type: "rewrite", pathname: `/register/${T_ID}` }],
    ["/results/ipl-2027/opengraph-image", { type: "rewrite", pathname: `/results/${T_ID}/opengraph-image` }],
    ["/tournament/ipl-2027/teams", { type: "rewrite", pathname: `/tournament/${T_ID}/teams` }],
    ["/auction/ipl-2027", { type: "rewrite", pathname: `/auction/${ROOM_ID}` }],
    ["/auction/ipl-2027/qr", { type: "rewrite", pathname: `/auction/${ROOM_ID}/qr` }],
    // The id, an earlier name or another case: forward to the current name.
    [`/register/${T_ID}`, { type: "redirect", pathname: "/register/ipl-2027" }],
    ["/register/summer-cup", { type: "redirect", pathname: "/register/ipl-2027" }],
    ["/register/IPL-2027", { type: "redirect", pathname: "/register/ipl-2027" }],
    [`/tournament/${T_ID}/registrations`, { type: "redirect", pathname: "/tournament/ipl-2027/registrations" }],
    [`/auction/${ROOM_ID}/overlay`, { type: "redirect", pathname: "/auction/ipl-2027/overlay" }],
    // No auction room yet: a page that opens the auction once it exists.
    ["/auction/no-room-cup", { type: "rewrite", pathname: "/auction/waiting" }],
  ])("%s", async (path, expected) => {
    expect(await routeTournamentLink(path, resolver)).toEqual(expected);
  });

  test.each([
    "/register/unknown-cup",
    "/results/unknown-cup",
    "/auction/unknown-cup",
    "/tournament/unknown-cup/teams",
  ])("%s: nothing by that name shows the link-not-found page", async (path) => {
    expect(await routeTournamentLink(path, resolver)).toEqual({ type: "rewrite", pathname: "/link-not-found" });
  });

  test("when the lookup itself fails the request goes through unchanged", async () => {
    expect(await routeTournamentLink("/register/ipl-2027", async () => undefined)).toBeNull();
  });

  test.each([
    "/register/old-id", // a tournament with no name yet keeps its id link
    "/auction/no-room-cup/qr", // the QR page only needs the link itself
    "/auction/waiting",
    "/tournament/create",
    "/auction/create",
    "/dashboard",
    "/",
    "/register/%E0%A4%A", // a broken escape
  ])("leaves %s alone", async (path) => {
    expect(await routeTournamentLink(path, resolver)).toBeNull();
  });

  test("never looks up fixed pages", async () => {
    const spy = vi.fn(resolver);
    await routeTournamentLink("/tournament/create", spy);
    await routeTournamentLink("/auction/waiting", spy);
    await routeTournamentLink("/admin/live", spy);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("linkSegment", () => {
  test.each([
    ["/tournament/ipl-2027/teams", "tournament", "ipl-2027"],
    ["/register/ipl-2027", "register", "ipl-2027"],
    ["/auction/ipl-2027/qr", "auction", "ipl-2027"],
    ["/results/ipl-2027", "auction", null],
    [null, "tournament", null],
  ] as const)("%s (%s) → %s", (pathname, prefix, segment) => {
    expect(linkSegment(pathname, prefix)).toBe(segment);
  });
});
