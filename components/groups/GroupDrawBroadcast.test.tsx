// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { renderToString } from "react-dom/server";

// A bare OBS Browser Source: no session, so no auth hooks.
const queryResults = new Map<string, unknown>();
vi.mock("convex/react", () => ({
  useQuery: (ref: { _name: string }) => queryResults.get(ref._name),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    groupDraws: { getByTournament: { _name: "draw" } },
    teams: { listByTournament: { _name: "teams" } },
    tournaments: { getBranding: { _name: "branding" } },
  },
}));

import { GroupDrawBroadcast } from "./GroupDrawBroadcast";

const team = (id: string, name: string) => ({ _id: id, name, colorPrimary: "#111111", colorSecondary: "#222222" });
const draw = {
  numGroups: 2,
  status: "locked",
  updatedAt: 1,
  assignments: [
    { teamId: "a", group: "A", slot: 1, slotLabel: "A1" },
    { teamId: "b", group: "B", slot: 1, slotLabel: "B1" },
  ],
};

function render(currentDraw: unknown) {
  queryResults.set("draw", currentDraw);
  queryResults.set("teams", [team("a", "Mumbai Mavericks"), team("b", "Delhi Dynamos")]);
  queryResults.set("branding", { name: "Test Cup", sponsors: [] });
  return renderToString(<GroupDrawBroadcast tournamentId="t1" />);
}

describe("GroupDrawBroadcast", () => {
  test("a draw already made is shown in full, with no buttons", () => {
    const html = render(draw);
    for (const text of ["Test Cup", "Group <!-- -->A", "Group <!-- -->B", "Mumbai Mavericks", "Delhi Dynamos"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Awaiting draw");
    expect(html).not.toContain("<button");
  });

  test("waits when there is no draw yet", () => {
    const html = render(null);
    expect(html).toContain("Test Cup");
    expect(html).toContain("starting soon");
  });
});
