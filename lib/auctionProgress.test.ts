import { describe, expect, test } from "vitest";
import { auctionProgress, startsUnsoldRound } from "./auctionProgress";

describe("auctionProgress — the 'X / N' counter (auction page and broadcast)", () => {
  test("main round: players put up so far, of everyone in the auction", () => {
    expect(auctionProgress({}, { total: 80, pending: 68 })).toEqual({ label: "Main Round", current: 12, total: 80, unsold: false });
    expect(auctionProgress({ auctionPhase: "main" }, { total: 80, pending: 80 })).toMatchObject({ current: 0, total: 80 });
  });

  test("unsold rounds: the queue cursor of that round's queue, numbered from 1", () => {
    expect(auctionProgress({ auctionPhase: "unsold", roundNumber: 2, unsoldCursor: 3, unsoldRoundTotal: 10 }, { total: 80, pending: 0 })).toEqual({
      label: "Unsold Round 1",
      current: 3,
      total: 10,
      unsold: true,
    });
    expect(auctionProgress({ auctionPhase: "unsold", roundNumber: 3, unsoldCursor: 12, unsoldRoundTotal: 10 }, undefined)).toMatchObject({
      label: "Unsold Round 2",
      current: 10, // never past the total
    });
  });

  test("nothing to count: no counter", () => {
    expect(auctionProgress({}, undefined)).toBeNull();
    expect(auctionProgress({}, { total: 0, pending: 0 })).toBeNull();
    expect(auctionProgress({ auctionPhase: "unsold" }, { total: 80, pending: 0 })).toBeNull();
  });
});

describe("startsUnsoldRound — when the 'Unsold Players Auction' banner shows", () => {
  test("only on the live switch from the main round into the unsold round", () => {
    expect(startsUnsoldRound("main", "unsold")).toBe(true);
    // Joining while the unsold round is already on: no banner.
    expect(startsUnsoldRound(null, "unsold")).toBe(false);
    expect(startsUnsoldRound("unsold", "unsold")).toBe(false);
    expect(startsUnsoldRound("main", "main")).toBe(false);
  });
});
