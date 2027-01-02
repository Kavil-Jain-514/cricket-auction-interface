// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { renderToString } from "react-dom/server";

// The overlay must work as a bare OBS Browser Source: no Clerk provider, no
// session. Convex hooks are stubbed; Clerk is NOT mocked or provided, so any
// Clerk hook use would throw here.
const queryResults = new Map<string, unknown>();
const connection = { kind: "live" as "live" | "reconnecting" };
vi.mock("@/lib/useConnectionView", () => ({
  useConnectionView: () =>
    connection.kind === "live" ? { kind: "live" } : { kind: "reconnecting", secondsStale: 5, offerReload: false },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    return queryResults.get(String((ref as { _name?: string })?._name ?? ref));
  },
  useConvexAuth: () => {
    throw new Error("overlay must not read auth state");
  },
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    auctions: {
      getLiveAuction: { _name: "getLiveAuction" },
      getAuctionRoster: { _name: "getAuctionRoster" },
      getLatestSaleEvent: { _name: "getLatestSaleEvent" },
    },
    tournaments: {
      getBranding: { _name: "getBranding" },
    },
  },
}));

import { BroadcastOverlay, stageFit } from "./BroadcastOverlay";
import { OverlayStage, OverlayUnsoldBanner, TeamsPanel, sponsorPage, type OverlayView } from "./OverlayStage";
import { OverlayResult } from "./OverlayResult";

const now = Date.now();
const live = {
  auctionRoom: {
    _id: "room1",
    tournamentId: "t1",
    status: "live",
    currentPlayerId: "p1",
    bidTimerEndsAt: now + 20_000,
  },
  currentBidAmount: 150_000,
  currentBidTeamId: "teamA",
  currentBidTeam: { _id: "teamA", name: "Mumbai Mavericks", colorPrimary: "#1d4ed8" },
  recentBids: [
    { _id: "b2", teamId: "teamA", amount: 150_000, timestamp: now },
    { _id: "b1", teamId: "teamB", amount: 125_000, timestamp: now - 1_000 },
  ],
  totalBidsCount: 2,
  serverTime: now,
};
const roster = {
  currentPlayer: { _id: "p1", name: "Virat Kohli", role: "Batter", basePrice: 100_000 },
  teams: [
    { _id: "teamA", name: "Mumbai Mavericks", colorPrimary: "#1d4ed8", purseRemaining: 850_000, purseSpent: 150_000, playerCount: 1 },
    { _id: "teamB", name: "Delhi Dynamos", colorPrimary: "#dc2626", purseRemaining: 1_000_000, purseSpent: 0, playerCount: 0 },
  ],
  tournament: {
    _id: "t1",
    name: "Test Cup",
    settings: { basePurse: 1_000_000, minBidIncrement: 25_000, maxPlayersPerTeam: 3, bidTimerSeconds: 30, footerText: "Hosted by Sunrise CC" },
  },
  soldPlayers: [],
  stats: { total: 10, pending: 8, sold: 1, unsold: 0, inAuction: 1 },
};

const ORG_LOGO = "https://res.cloudinary.com/demo/image/upload/org.png";
const branding = {
  name: "Test Cup",
  organizationLogoUrl: ORG_LOGO,
  sponsors: [{ name: "Acme Paints", logoUrl: "https://res.cloudinary.com/demo/image/upload/acme.png" }, { name: "Sunrise Bakery" }],
};

function setData() {
  queryResults.set("getLiveAuction", live);
  queryResults.set("getAuctionRoster", roster);
  queryResults.set("getLatestSaleEvent", null);
  queryResults.set("getBranding", branding);
}

describe("BroadcastOverlay — no session", () => {
  test("mounts while data is loading", () => {
    queryResults.clear();
    const html = renderToString(
      <BroadcastOverlay roomId="room1" theme="dark" safe={false} />,
    );
    expect(html).toContain("data-broadcast-overlay");
  });

  test("mounts with live data: branding and footer, player held until the photo loads", () => {
    setData();
    const html = renderToString(
      <BroadcastOverlay roomId="room1" theme="dark" safe={false} />,
    );
    expect(html).toContain("Hosted by Sunrise CC");
    // Effects never run on the server, so the photo preload hasn't finished.
    expect(html).not.toContain("Virat Kohli");
  });

  test("shows the organisation logo and sponsors from tournaments:getBranding", () => {
    setData();
    const html = renderToString(
      <BroadcastOverlay roomId="room1" theme="dark" safe={false} />,
    );
    expect(html).toContain("data-org-logo");
    expect(html).toContain("data-sponsor-strip");
    expect(html).toContain("Acme Paints");
    expect(html).toContain("Sunrise Bakery");
  });

  test("no team board or open Teams panel before a player is on screen", () => {
    setData();
    const html = renderToString(
      <BroadcastOverlay roomId="room1" theme="light" safe />,
    );
    expect(html).toContain("data-teams-button");
    expect(html).not.toContain("data-teams-panel");
    expect(html).not.toContain("₹10.00L"); // Delhi's purse
  });
});

const stageView: OverlayView = {
  theme: "dark",
  safe: false,
  tournament: { name: "Test Cup", footerText: "Hosted by Sunrise CC" },
  status: "live",
  player: { _id: "p1", name: "Virat Kohli", role: "Batter", playerNumber: 18, age: 36, battingBowlingHand: "Right-handed" },
  basePrice: 100_000,
  currentBid: 150_000,
  isFirstBid: false,
  leadingTeam: { name: "Mumbai Mavericks", colorPrimary: "#1d4ed8" },
  teams: [],
  countdown: { enabled: true, secondsLeft: 8, fraction: 0.27, tone: "amber", paused: false, expired: false },
  soldPlayers: [],
  stats: { total: 0, sold: 0, unsold: 0 },
};

const twoTeams = roster.teams;

describe("OverlayStage — auction progress", () => {
  test("the card shows how far the auction has got: player X of N", () => {
    const html = renderToString(
      <OverlayStage {...stageView} progress={{ label: "Main Round", current: 12, total: 80, unsold: false }} />,
    );
    expect(html).toContain("data-auction-progress");
    expect(html).toMatch(/Player <!-- -->12<!-- --> \/ <!-- -->80/);
  });

  test("in an unsold round it names the round, counted against that round's players", () => {
    const html = renderToString(
      <OverlayStage {...stageView} progress={{ label: "Unsold Round 1", current: 3, total: 10, unsold: true }} />,
    );
    expect(html).toContain("Unsold Round 1");
    expect(html).toMatch(/3<!-- --> \/ <!-- -->10/);
  });

  test("no counter without progress", () => {
    expect(renderToString(<OverlayStage {...stageView} progress={null} />)).not.toContain("data-auction-progress");
  });

  test("the Unsold Players Auction banner, with how many are up for re-auction", () => {
    const html = renderToString(<OverlayUnsoldBanner theme="dark" playersUp={7} />);
    expect(html).toContain("data-unsold-round-banner");
    expect(html).toContain("UNSOLD PLAYERS");
    expect(html).toMatch(/7<!-- --> players up for re-auction/);
    expect(renderToString(<OverlayUnsoldBanner theme="light" playersUp={1} />)).toMatch(/1<!-- --> player up for re-auction/);
  });
});

describe("OverlayStage — layouts", () => {
  test("player, base, bid and leading team, with every detail", () => {
    const html = renderToString(<OverlayStage {...stageView} />);
    for (const text of ["data-full-layout", "Virat Kohli", "Base ₹1.00L", "₹1.50L", "Mumbai Mavericks", "#<!-- -->18", "Right-handed", "36 yrs"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("data-teams-button"); // no teams in this view
  });

  test("full layout: photo and details split the card in half, timer above the card", () => {
    const html = renderToString(<OverlayStage {...stageView} />);
    expect(html).toContain("grid-cols-2");
    expect(html).toContain("w-full! h-full!");
    // The ring renders in the header slot, before the card and its details.
    const timerAt = html.indexOf('role="timer"');
    expect(timerAt).toBeGreaterThan(html.indexOf("data-header-timer"));
    expect(timerAt).toBeLessThan(html.indexOf("data-full-layout"));
    expect(html.split('role="timer"')).toHaveLength(2); // exactly one ring
  });

  test("before the first bid: full-size card, no team board yet, Teams button", () => {
    const html = renderToString(<OverlayStage {...stageView} isFirstBid teams={twoTeams} />);
    expect(html).toContain("data-full-layout");
    expect(html).toContain("data-teams-button");
    expect(html).not.toContain("data-team-board");
    expect(html).not.toContain("data-compact-player");
    expect(html).not.toContain("data-teams-panel");
  });

  test("once bidding starts: smaller card and every team with purse, players left and max bid", () => {
    const teams = [
      { ...twoTeams[0], playersNeeded: 2, maxAllowedBid: 650_000 },
      { ...twoTeams[1], playersNeeded: 3, maxAllowedBid: 800_000 },
    ];
    const html = renderToString(
      <OverlayStage {...stageView} leadingTeam={{ _id: "teamA", ...stageView.leadingTeam! }} teams={teams} maxPlayersPerTeam={3} />,
    );
    expect(html).toContain("data-compact-player");
    expect(html).toContain("data-team-board");
    expect(html).toContain("Virat Kohli");
    for (const text of ["Mumbai Mavericks", "Delhi Dynamos", "₹8.50L", "₹10.00L", "₹6.50L", "₹8.00L", "PURSE LEFT", "PLAYERS LEFT", "MAX BID"]) {
      expect(html).toContain(text);
    }
    expect(html.split("data-team-row").length - 1).toBe(2);
    expect(html.split("data-leading-team-row").length - 1).toBe(1);
  });

  test("team board: players left falls back to squad size less players bought", () => {
    const html = renderToString(<OverlayStage {...stageView} teams={twoTeams} maxPlayersPerTeam={3} />);
    const board = html.slice(html.indexOf("data-team-board"));
    expect(board).toMatch(/Mumbai Mavericks[\s\S]*?>2</);
  });

  test("team board: team names, no logos", () => {
    const LOGO = "https://res.cloudinary.com/demo/image/upload/mumbai.png";
    const teams = [{ ...twoTeams[0], logoUrl: LOGO }, twoTeams[1]];
    const html = renderToString(<OverlayStage {...stageView} teams={teams} />);
    const board = html.slice(html.indexOf("data-team-board"));
    expect(board).toContain("Mumbai Mavericks");
    expect(board).toContain("Delhi Dynamos");
    expect(board).not.toContain("mumbai.png");
  });

  test("team board: half the teams each side of the player card, full names", () => {
    const longName = "Maharashtra Mighty Warriors Cricket Club";
    const teams = [
      { ...twoTeams[0], name: longName },
      twoTeams[1],
      { ...twoTeams[1], _id: "teamC", name: "Chennai Chargers" },
    ];
    const html = renderToString(<OverlayStage {...stageView} teams={teams} />);
    const left = html.indexOf('data-team-board="left"');
    const card = html.indexOf("data-compact-player");
    const right = html.indexOf('data-team-board="right"');
    expect(left).toBeGreaterThan(-1);
    expect(left).toBeLessThan(card);
    expect(card).toBeLessThan(right);
    // First half (rounded up) on the left.
    expect(html.slice(left, card)).toContain(longName);
    expect(html.slice(left, card)).toContain("Delhi Dynamos");
    expect(html.slice(right)).toContain("Chennai Chargers");
    expect(html.slice(left)).not.toContain("truncate");
  });

  test("couple tournaments: the team board and teams panel count couples, not players", () => {
    const couple = { ...stageView, tournament: { ...stageView.tournament!, couple: true } };
    const teams = [{ ...twoTeams[0], playersNeeded: 2 }, { ...twoTeams[1], playersNeeded: 3 }];
    const board = renderToString(
      <OverlayStage {...couple} leadingTeam={{ _id: "teamA", ...stageView.leadingTeam! }} teams={teams} maxPlayersPerTeam={3} />,
    );
    expect(board).toContain("COUPLES LEFT");
    expect(board).not.toContain("PLAYERS LEFT");
    const panel = renderToString(<TeamsPanel view={{ ...couple, teams: twoTeams, maxPlayersPerTeam: 5 }} onClose={() => {}} />);
    expect(panel).toContain("COUPLES");
    expect(panel).not.toContain("PLAYERS");
  });

  test("no team board between players", () => {
    const html = renderToString(<OverlayStage {...stageView} player={null} teams={twoTeams} />);
    expect(html).not.toContain("data-team-board");
  });


  test("teams panel: every team with players bought and purse left", () => {
    const html = renderToString(
      <TeamsPanel view={{ ...stageView, teams: twoTeams, maxPlayersPerTeam: 15 }} onClose={() => {}} />,
    );
    expect(html).toContain("data-teams-panel");
    expect(html).toContain("Test Cup · Teams");
    expect(html).toContain("Mumbai Mavericks");
    expect(html).toContain("Delhi Dynamos");
    expect(html).toContain("₹8.50L");
    expect(html).toContain("₹10.00L");
    expect(html).toContain("Spent ₹1.50L");
    expect(html).toContain(" / 15");
  });

  test("teams panel: max bid per team; squad full and blocked teams say so", () => {
    const teams = [
      { ...twoTeams[0], maxAllowedBid: 650_000 },
      { ...twoTeams[1], maxAllowedBid: 900_000, isSquadFull: true },
      { ...twoTeams[1], _id: "teamC", name: "Chennai Chargers", maxAllowedBid: 700_000, ruleBlock: "Max 2 bowlers" },
    ];
    const html = renderToString(<TeamsPanel view={{ ...stageView, teams }} onClose={() => {}} />);
    expect(html).toContain("MAX BID");
    expect(html).toContain("₹6.50L");
    expect(html).toContain("Squad full");
    expect(html).not.toContain("₹9.00L");
    expect(html).toContain("Can&#x27;t bid");
    expect(html).not.toContain("₹7.00L");
  });

  test("teams panel: no max bid row when the roster has none", () => {
    const html = renderToString(<TeamsPanel view={{ ...stageView, teams: twoTeams }} onClose={() => {}} />);
    expect(html).not.toContain("MAX BID");
  });

  test("no organisation logo or sponsors: neither shows", () => {
    const html = renderToString(<OverlayStage {...stageView} />);
    expect(html).not.toContain("data-org-logo");
    expect(html).not.toContain("data-sponsor-strip");
  });

  test("sponsor without a logo shows its name in the tile", () => {
    const html = renderToString(
      <OverlayStage {...stageView} tournament={{ name: "Test Cup", sponsors: [{ name: "Sunrise Bakery" }] }} />,
    );
    expect(html).toContain("data-sponsor-strip");
    expect(html).toContain("Sunrise Bakery");
  });

  test("sponsors sit bottom-centre in large tiles, the footer text stays on the right", () => {
    const html = renderToString(
      <OverlayStage
        {...stageView}
        tournament={{ name: "Test Cup", footerText: "Hosted by Sunrise CC", sponsors: [{ name: "Sunrise Bakery" }] }}
      />,
    );
    expect(html).toMatch(/data-sponsor-strip[^>]*class="[^"]*col-start-2[^"]*justify-self-center|class="[^"]*col-start-2[^"]*justify-self-center[^"]*"[^>]*data-sponsor-strip/);
    expect(html).toContain("h-24 w-52");
    expect(html).toMatch(/class="[^"]*col-start-3[^"]*justify-self-end[^"]*"[^>]*>Hosted by Sunrise CC/);
  });

  test("timer off hides the ring", () => {
    const html = renderToString(
      <OverlayStage {...stageView} countdown={{ ...stageView.countdown, enabled: false }} />,
    );
    expect(html).not.toContain('role="timer"');
  });
});

describe("BroadcastOverlay — connection (AUDIT 2026-10 P1-13)", () => {
  test("hides the card while disconnected instead of streaming a frozen price", () => {
    setData();
    connection.kind = "reconnecting";
    try {
      const html = renderToString(
        <BroadcastOverlay roomId="room1" theme="dark" safe={false} />,
      );
      expect(html).toContain("data-broadcast-overlay");
      expect(html).not.toContain("data-teams-button");
      expect(html).not.toContain("Hosted by Sunrise CC");
    } finally {
      connection.kind = "live";
    }
  });
});

describe("OverlayResult — static SOLD / UNSOLD card", () => {
  test("sold: player, team and price, with no animation", () => {
    const html = renderToString(
      <OverlayResult sold playerName="Virat Kohli" teamName="Mumbai Mavericks" teamColor="#1d4ed8" amount={150_000} />,
    );
    expect(html).toContain("SOLD!");
    expect(html).toContain("Virat Kohli");
    expect(html).toContain("Mumbai Mavericks");
    expect(html).toContain("₹1.50L");
    expect(html).not.toMatch(/animate|transform/);
  });

  test("unsold: base price and no team", () => {
    const html = renderToString(
      <OverlayResult sold={false} playerName="Virat Kohli" teamName={null} amount={100_000} />,
    );
    expect(html).toContain("UNSOLD");
    expect(html).toContain("Base Price: ₹1.00L");
    expect(html).toContain("No bids received");
  });
});

describe("stageFit — fills the window with no gap", () => {
  test("1920x1080 Browser Source: unchanged", () => {
    expect(stageFit(1920, 1080)).toEqual({ scale: 1, width: 1920, height: 1080 });
  });

  test("wider than 16:9: full height, stage widens to the edge", () => {
    const fit = stageFit(3016, 1536);
    expect(fit.height).toBeCloseTo(1080);
    expect(fit.width * fit.scale).toBeCloseTo(3016);
    expect(fit.width).toBeGreaterThan(1920);
  });

  test("taller than 16:9: full width, stage heightens to the edge", () => {
    const fit = stageFit(1440, 1080);
    expect(fit.width).toBeCloseTo(1920);
    expect(fit.height * fit.scale).toBeCloseTo(1080);
    expect(fit.height).toBeGreaterThan(1080);
  });

  test("zero-size window falls back to the base stage", () => {
    expect(stageFit(0, 0)).toEqual({ scale: 1, width: 1920, height: 1080 });
  });
});

describe("OverlayStage — title sponsor", () => {
  const sponsors = [
    ...["a", "b", "c", "d", "e", "f", "g"].map((name) => ({ name })),
    { name: "Acme Steel", type: "Title Sponsor", logoUrl: "https://res.cloudinary.com/demo/image/upload/acme.png" },
  ];

  test("sits first in the sponsor strip in a larger gold-framed tile, outside the rotation", () => {
    const html = renderToString(<OverlayStage {...stageView} tournament={{ name: "Test Cup", sponsors }} />);
    const strip = html.indexOf("data-sponsor-strip");
    const featured = html.indexOf("data-title-sponsor");
    expect(featured).toBeGreaterThan(strip);
    expect(featured).toBeLessThan(html.indexOf('title="a"'));
    expect(html).toContain("Title Sponsor");
    // The other 7 rotate 6 at a time; the title sponsor is always on screen.
    expect(html).toContain('title="f"');
    expect(html).not.toContain('title="g"');
  });

  test("shows on the auction-complete screen too", () => {
    const html = renderToString(<OverlayStage {...stageView} status="completed" tournament={{ name: "Test Cup", sponsors }} />);
    expect(html).toContain("data-auction-complete");
    expect(html).toContain("data-title-sponsor");
  });

  test("no title sponsor: no featured tile", () => {
    const html = renderToString(<OverlayStage {...stageView} tournament={{ name: "Test Cup", sponsors: [{ name: "a" }] }} />);
    expect(html).not.toContain("data-title-sponsor");
  });
});

describe("sponsorPage — sponsors rotate in groups", () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  test("a group per page, wrapping round", () => {
    expect(sponsorPage(names, 0, 6)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(sponsorPage(names, 1, 6)).toEqual(["g", "h"]);
    expect(sponsorPage(names, 2, 6)).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
  test("fewer than a page: all of them, every page", () => {
    expect(sponsorPage(["a", "b"], 3, 6)).toEqual(["a", "b"]);
  });
});

describe("player photos keep the face in frame", () => {
  const CLOUD_PHOTO = "https://res.cloudinary.com/demo/image/upload/v1/cricket-auction/players/vk.jpg";
  const DRIVE_PHOTO = "https://lh3.googleusercontent.com/d/vk";
  const withPhoto = (photoUrl: string): OverlayView => ({ ...stageView, player: { ...stageView.player!, photoUrl } });

  test("a Cloudinary photo is cropped around the face", () => {
    const html = renderToString(<OverlayStage {...withPhoto(CLOUD_PHOTO)} />);
    expect(html).toContain("/upload/c_fill,g_auto:faces,ar_1:1,");
    expect(html).not.toContain('data-photo-fit="whole"');
  });

  test("a Drive photo is shown whole over a blurred copy", () => {
    const html = renderToString(<OverlayStage {...withPhoto(DRIVE_PHOTO)} />);
    expect(html).toContain('data-photo-fit="whole"');
    expect(html).toContain("object-contain");
    expect(html).toContain("blur-2xl");
  });

  test("the SOLD card crops around the face too", () => {
    const html = renderToString(
      <OverlayResult sold playerName="Virat Kohli" playerPhotoUrl={CLOUD_PHOTO} teamName="Mumbai Mavericks" amount={150_000} />,
    );
    expect(html).toContain("g_auto:faces");
  });
});

describe("BroadcastOverlay: auction completed", () => {
  const completedData = () => {
    setData();
    queryResults.set("getLiveAuction", {
      ...live,
      auctionRoom: { ...live.auctionRoom, status: "completed", currentPlayerId: undefined },
    });
    queryResults.set("getAuctionRoster", {
      ...roster,
      currentPlayer: null,
      soldPlayers: [
        { _id: "s1", name: "Rohit Sharma", role: "Batter", soldPrice: 150_000, teamId: "teamA" },
        { _id: "s2", name: "Jasprit Bumrah", role: "Bowler", soldPrice: 300_000, teamId: "teamB" },
      ],
      stats: { total: 3, pending: 0, sold: 2, unsold: 1, inAuction: 0 },
    });
  };

  test("shows the summary with no buttons", () => {
    completedData();
    const html = renderToString(<BroadcastOverlay roomId="room1" theme="dark" safe={false} />);

    for (const text of ["Auction Complete", "Players Sold", "Unsold", "Total Players", "Top 10 Buys", "Team Spending", "Mumbai Mavericks", "Delhi Dynamos"]) {
      expect(html).toContain(text);
    }
    // Highest price first.
    expect(html.indexOf("Jasprit Bumrah")).toBeLessThan(html.indexOf("Rohit Sharma"));
    expect(html).toContain("Hosted by Sunrise CC");
    expect(html).not.toContain("<button");
  });
});
