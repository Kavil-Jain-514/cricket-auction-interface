// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { AdminTeamsPanel, splitTeams, type AdminTeamsPanelProps } from "./AdminTeamsPanel";

const team = (over: Partial<AdminTeamsPanelProps["teams"][number]> = {}) => ({
  _id: "t1",
  name: "Mumbai Mavericks",
  colorPrimary: "#1d4ed8",
  purseRemaining: 1_000_000,
  playerCount: 3,
  playersNeeded: 12,
  isSquadFull: false,
  maxAllowedBid: 450_000,
  ruleBlock: null,
  ...over,
});

const props = (teams: AdminTeamsPanelProps["teams"], over: Partial<AdminTeamsPanelProps> = {}): AdminTeamsPanelProps => ({
  teams,
  soldPlayers: [],
  currentPlayer: { _id: "p1", name: "Virat", basePrice: 100_000 },
  auctionRoomStatus: "live",
  isFirstBid: true,
  minNextBid: 100_000,
  maxPlayersPerTeam: 15,
  tournamentBasePrice: 100_000,
  bidding: null,
  getCustomBidAmount: (_id, min) => min,
  setCustomBidAmount: () => {},
  onBid: () => {},
  ...over,
});

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("AdminTeamsPanel — each team's max bid for the current player", () => {
  test("every team shows the most it can bid, before anyone types an amount", () => {
    const html = renderToString(
      <AdminTeamsPanel {...props([team(), team({ _id: "t2", name: "Delhi Dynamos", maxAllowedBid: 900_000 })])} />,
    );
    const max = html.match(/data-max-bid[^>]*>/g) ?? [];
    expect(max).toHaveLength(2);
    expect(text(html)).toContain("Max bid ₹4.50L");
    expect(text(html)).toContain("Max bid ₹9.00L");
  });

  test("a team whose max is below the next bid is told it can't bid", () => {
    const html = renderToString(<AdminTeamsPanel {...props([team({ maxAllowedBid: 80_000 })])} />);
    expect(text(html)).toContain("Max bid ₹80,000");
    expect(text(html)).toMatch(/below the next bid/i);
  });

  test("no max bid without a player on the block, for a full squad, or when a squad rule blocks the team", () => {
    expect(renderToString(<AdminTeamsPanel {...props([team()], { currentPlayer: null })} />)).not.toContain("data-max-bid");
    expect(renderToString(<AdminTeamsPanel {...props([team({ isSquadFull: true })])} />)).not.toContain("data-max-bid");
    expect(renderToString(<AdminTeamsPanel {...props([team({ ruleBlock: "Marquee 2/2 max" })])} />)).not.toContain("data-max-bid");
  });
});

describe("splitTeams — teams on both sides of the auctioneer's screen", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `T${i + 1}` }));

  test("the first half goes left, the rest right; an odd one out goes left", () => {
    expect(splitTeams(names(4))).toEqual([names(4).slice(0, 2), names(4).slice(2)]);
    const [left, right] = splitTeams(names(7));
    expect(left.map((t) => t.name)).toEqual(["T1", "T2", "T3", "T4"]);
    expect(right.map((t) => t.name)).toEqual(["T5", "T6", "T7"]);
  });

  test("a single team, or none, sits on the left", () => {
    expect(splitTeams(names(1))).toEqual([names(1), []]);
    expect(splitTeams([])).toEqual([[], []]);
  });
});

describe("AdminTeamsPanel sides", () => {
  test("the left panel sits left of the stage on large screens and carries the raises tray", () => {
    const html = renderToString(
      <AdminTeamsPanel {...props([team()])} side="left">
        <div data-raises-tray />
      </AdminTeamsPanel>,
    );
    expect(html).toContain('data-teams-side="left"');
    expect(html).toContain("lg:order-1");
    expect(html).toContain("data-raises-tray");
  });

  test("the right panel sits right of the stage, with no second Teams heading on phones", () => {
    const html = renderToString(<AdminTeamsPanel {...props([team()])} side="right" />);
    expect(html).toContain('data-teams-side="right"');
    expect(html).toContain("lg:order-3");
    expect(html).toMatch(/<h3[^>]*class="[^"]*hidden lg:flex lg:invisible/);
  });
});
