// convex/auctions.ts - The live auction's Convex functions.
//
// Registrations only (AUDIT 2026-12 F-14): each handler lives in a phase
// module below, and is registered here so its path stays auctions:<name>.
// Consoles and paddles open across a deploy keep calling these paths, so
// never move a registration out of this file.
//
// Hot/cold split (CLAUDE.md): auctionLiveQueries re-runs on every bid and
// stays small; auctionRosterQueries re-runs once per player and never reads
// the auctionRooms document.
import { mutation, query } from "./_generated/server";
import * as control from "./auctionControl";
import * as bidding from "./auctionBidding";
import * as sales from "./auctionSales";
import * as rounds from "./auctionRounds";
import * as live from "./auctionLiveQueries";
import * as roster from "./auctionRosterQueries";

// Auction rooms: create, start, pause, resume and restart.
export const createAuctionRoom = mutation(control.createAuctionRoom);
export const startAuction = mutation(control.startAuction);
export const pauseAuction = mutation(control.pauseAuction);
export const resumeAuction = mutation(control.resumeAuction);
export const restartAuction = mutation(control.restartAuction);

// Bids: console bids, owner raises and the requests they queue, and reverting the last bid.
export const placeBid = mutation(bidding.placeBid);
export const raiseBid = mutation(bidding.raiseBid);
export const acceptBidRequest = mutation(bidding.acceptBidRequest);
export const rejectBidRequest = mutation(bidding.rejectBidRequest);
export const revertLastBid = mutation(bidding.revertLastBid);

// Selling a player, final unsold, and restarting the player in auction.
export const finalizePlayerSale = mutation(sales.finalizePlayerSale);
export const markPlayerFinalUnsold = mutation(sales.markPlayerFinalUnsold);
export const restartCurrentPlayer = mutation(sales.restartCurrentPlayer);

// Choosing the next player and resolving a stalled round.
export const startNextPlayer = mutation(rounds.startNextPlayer);
export const resolveStalledRound = mutation(rounds.resolveStalledRound);

// The hot queries: re-run on every bid, so they stay small and never read the players or teams tables broadly.
export const getLiveAuction = query(live.getLiveAuction);
export const getMyPaddle = query(live.getMyPaddle);
export const getPendingBidRequests = query(live.getPendingBidRequests);
export const getLatestSaleEvent = query(live.getLatestSaleEvent);

// The cold queries: re-run once per player, and never read the auctionRooms document.
export const getAuctionRoster = query(roster.getAuctionRoster);
export const getSoldPlayers = query(roster.getSoldPlayers);
export const getAuctionHistory = query(roster.getAuctionHistory);
export const getReconciliation = query(roster.getReconciliation);
export const getUnmergedSolos = query(roster.getUnmergedSolos);
export const getAuctionRooms = query(roster.getAuctionRooms);
