// @vitest-environment node
// AUDIT 2026-12 F-14: convex/auctions.ts is split by phase. Function paths
// must not change (auctions:placeBid and the rest): a console or paddle left
// open across a deploy keeps calling the old paths mid-auction. So
// auctions.ts keeps every registration, one line each, and the handlers live
// in phase modules that register nothing themselves.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as auctions from "./auctions";

/** Each phase module, and what it holds. */
const PHASE_MODULES = {
  auctionControl: "rooms: create, start, pause, resume, restart",
  auctionBidding: "bids: console bids, owner raises and their requests, revert",
  auctionSales: "sold, final unsold, restarting the current player",
  auctionRounds: "the next player, stalled rounds",
  auctionLiveQueries: "the hot queries, re-run on every bid",
  auctionRosterQueries: "the cold queries, re-run once per player",
} as const;

/** The auctions:* functions clients call today, by kind. */
const EXPECTED_FUNCTIONS = {
  createAuctionRoom: "mutation",
  startAuction: "mutation",
  pauseAuction: "mutation",
  resumeAuction: "mutation",
  restartAuction: "mutation",
  placeBid: "mutation",
  raiseBid: "mutation",
  acceptBidRequest: "mutation",
  rejectBidRequest: "mutation",
  revertLastBid: "mutation",
  finalizePlayerSale: "mutation",
  markPlayerFinalUnsold: "mutation",
  restartCurrentPlayer: "mutation",
  startNextPlayer: "mutation",
  resolveStalledRound: "mutation",
  getLiveAuction: "query",
  getMyPaddle: "query",
  getPendingBidRequests: "query",
  getLatestSaleEvent: "query",
  getAuctionRoster: "query",
  getSoldPlayers: "query",
  getAuctionHistory: "query",
  getReconciliation: "query",
  getUnmergedSolos: "query",
  getAuctionRooms: "query",
};

type Registered = { isQuery?: boolean; isMutation?: boolean; isAction?: boolean; isPublic?: boolean; isInternal?: boolean };
const kindOf = (value: unknown): string | null => {
  if (typeof value !== "function" && typeof value !== "object") return null;
  const fn = value as Registered | null;
  if (!fn) return null;
  const visibility = fn.isInternal ? "internal " : "";
  if (fn.isQuery) return `${visibility}query`;
  if (fn.isMutation) return `${visibility}mutation`;
  if (fn.isAction) return `${visibility}action`;
  return null;
};

describe("convex/auctions.ts", () => {
  test("registers the same public functions as before the split, under the same paths", () => {
    const registered = Object.fromEntries(
      Object.entries(auctions)
        .map(([name, value]) => [name, kindOf(value)] as const)
        .filter(([, kind]) => kind !== null),
    );
    expect(registered).toEqual(EXPECTED_FUNCTIONS);
  });

  test("holds only registrations: every export is a Convex function, and it stays short", () => {
    const notFunctions = Object.entries(auctions).filter(([, value]) => kindOf(value) === null).map(([name]) => name);
    expect(notFunctions).toEqual([]);
    const lines = readFileSync(join(process.cwd(), "convex", "auctions.ts"), "utf8").split("\n").length;
    expect(lines).toBeLessThanOrEqual(150);
  });
});

describe("the phase modules", () => {
  test.each(Object.keys(PHASE_MODULES))("%s registers no Convex function of its own (no second path)", async (name) => {
    const mod: Record<string, unknown> = await import(`./${name}.ts`);
    const registered = Object.entries(mod).filter(([, value]) => kindOf(value) !== null).map(([key]) => key);
    expect(registered).toEqual([]);
  });

  test("each stays a reviewable size", () => {
    for (const name of Object.keys(PHASE_MODULES)) {
      const lines = readFileSync(join(process.cwd(), "convex", `${name}.ts`), "utf8").split("\n").length;
      expect({ name, ok: lines <= 700 }).toEqual({ name, ok: true });
    }
  });

  test("the hot module defines getLiveAuction and the cold one getAuctionRoster", async () => {
    const hot: Record<string, unknown> = await import("./auctionLiveQueries");
    const cold: Record<string, unknown> = await import("./auctionRosterQueries");
    expect(hot).toHaveProperty("getLiveAuction");
    expect(hot).not.toHaveProperty("getAuctionRoster");
    expect(cold).toHaveProperty("getAuctionRoster");
    expect(cold).not.toHaveProperty("getLiveAuction");
  });
});
