// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { AuctionCompleteScreen } from "./AuctionCompleteScreen";

// An empty tournamentId leaves out the share and export buttons, which need Convex.
const render = (onManagePlayers?: () => void) =>
  renderToString(
    <AuctionCompleteScreen
      tournamentName="Test Cup"
      tournamentId=""
      soldPlayers={[]}
      teams={[]}
      stats={{ total: 0, sold: 0, unsold: 0 }}
      onManagePlayers={onManagePlayers}
    />,
  );

describe("AuctionCompleteScreen: corrections after the auction", () => {
  test("whoever runs the auction gets Manage Players", () => {
    expect(render(() => {})).toContain("Manage Players");
  });

  test("viewers don't", () => {
    expect(render()).not.toContain("Manage Players");
  });
});
