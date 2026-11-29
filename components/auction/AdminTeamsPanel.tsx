"use client";

import { Users, Gavel } from 'lucide-react';
import { TeamLogo } from '@/components/ui/team-logo';
import { AmountInput } from '@/components/ui/amount-input';
import { cn, formatCurrency } from '@/lib/utils';
import { toast } from 'sonner';
import { RuleStatusLine, type RuleStatus } from './RuleStatusLine';

export interface AdminTeamsPanelProps {
  teams: Array<{
    _id: string;
    name: string;
    logoUrl?: string;
    colorPrimary: string;
    purseRemaining: number;
    playerCount?: number;
    maxAllowedBid?: number;
    playersNeeded?: number;
    isSquadFull?: boolean;
    /** Squad rule stopping this team from taking the current player. */
    ruleBlock?: string | null;
    ruleStatus?: RuleStatus[];
  }>;
  soldPlayers: Array<{ _id: string; teamId?: string }> | undefined;
  currentBidTeamId?: string;
  currentPlayer: { _id: string; name: string; basePrice?: number } | null | undefined;
  auctionRoomStatus: string;
  isFirstBid: boolean;
  minNextBid: number;
  maxPlayersPerTeam: number;
  tournamentBasePrice: number;
  bidding: string | null;
  getCustomBidAmount: (teamId: string, minBid: number) => number;
  setCustomBidAmount: (teamId: string, amount: number) => void;
  onBid: (teamId: string, amount: number) => void;
  /**
   * Which side of the stage this half of the teams sits on (large screens).
   * The auctioneer's screen shows one panel each side, so every team fits
   * without scrolling. On phones the two halves stack under the stage.
   */
  side?: 'left' | 'right';
  /** Rendered above the teams list (the confirm-mode raises tray). */
  children?: React.ReactNode;
}

/** The teams for the left and right panels: the first half (and an odd one out) left. */
export function splitTeams<T>(teams: readonly T[]): [T[], T[]] {
  const half = Math.ceil(teams.length / 2);
  return [teams.slice(0, half), teams.slice(half)];
}

export function AdminTeamsPanel({
  teams,
  soldPlayers,
  currentBidTeamId,
  currentPlayer,
  auctionRoomStatus,
  isFirstBid,
  minNextBid,
  maxPlayersPerTeam,
  tournamentBasePrice,
  bidding,
  getCustomBidAmount,
  setCustomBidAmount,
  onBid,
  side = 'left',
  children,
}: AdminTeamsPanelProps) {
  return (
    <aside
      data-teams-side={side}
      className={cn('col-span-12 lg:col-span-3', side === 'left' ? 'order-2 lg:order-1' : 'order-3 lg:order-3')}
    >
      {children}
      {/* The right half keeps the heading's space on large screens so both
          lists line up, and drops it on phones, where it follows the left half. */}
      <h3
        className={cn(
          'text-base sm:text-lg font-semibold items-center gap-2 mb-3 sm:mb-4',
          side === 'left' ? 'flex' : 'hidden lg:flex lg:invisible',
        )}
        aria-hidden={side === 'right' || undefined}
      >
        <Users className="w-4 h-4 sm:w-5 sm:h-5" />
        Teams
      </h3>
      <div className="grid grid-cols-2 sm:grid-cols-1 md:grid-cols-2 gap-2 sm:gap-3">
        {teams?.map((team) => {
          const isCurrentBidder = team._id === currentBidTeamId;
          const teamPlayerCount =
            team.playerCount ??
            (soldPlayers?.filter((p) => p.teamId === team._id).length || 0);
          // Squad-full and max bid come from the roster (same rule placeBid enforces).
          const hasReachedMaxPlayers =
            team.isSquadFull ?? teamPlayerCount >= maxPlayersPerTeam;
          const minBidForTeam = isFirstBid
            ? (currentPlayer?.basePrice ?? tournamentBasePrice)
            : minNextBid;
          const customAmount = getCustomBidAmount(team._id, minBidForTeam);
          const hasSufficientPurse = team.purseRemaining >= customAmount;

          // Check if bid exceeds max allowed for squad completion
          const maxAllowedBid = team.maxAllowedBid ?? team.purseRemaining;
          const exceedsMaxAllowed = customAmount > maxAllowedBid;
          // The most this team may bid for the current player (squad reserve
          // and purse, from the roster), shown up front so the auctioneer
          // knows before taking a bid. Hidden when the team can't bid anyway.
          const showMaxBid = !!currentPlayer && !hasReachedMaxPlayers && !team.ruleBlock;
          const maxBelowNextBid = maxAllowedBid < minBidForTeam;

          const isValidBid =
            customAmount >= minBidForTeam &&
            customAmount <= team.purseRemaining &&
            !exceedsMaxAllowed;
          const canBid =
            hasSufficientPurse &&
            !hasReachedMaxPlayers &&
            !team.ruleBlock &&
            isValidBid &&
            !!currentPlayer &&
            auctionRoomStatus === 'live';

          // Determine the error message
          let bidError: string | null = null;
          if (hasReachedMaxPlayers) {
            bidError = 'Squad full';
          } else if (team.ruleBlock && currentPlayer) {
            bidError = team.ruleBlock;
          } else if (exceedsMaxAllowed && team.playersNeeded && team.playersNeeded > 1) {
            bidError = `Max bid: ${formatCurrency(maxAllowedBid)} (need ${team.playersNeeded} more players)`;
          } else if (!hasSufficientPurse) {
            bidError = 'Insufficient purse';
          }

          return (
            <div
              key={team._id}
              onClick={() => {
                if (canBid) {
                  onBid(team._id, customAmount);
                } else if (bidError) {
                  toast.error(bidError);
                }
              }}
              className={`
                relative rounded-xl p-2.5 sm:p-3 border-2
                ${canBid ? 'cursor-pointer hover:border-blue-500 hover:bg-slate-700/50 active:scale-[0.98]' : 'cursor-not-allowed'}
                ${
                  isCurrentBidder
                    ? 'border-yellow-500 bg-yellow-500/10 shadow-lg shadow-yellow-500/20'
                    : 'border-slate-700 bg-slate-800/50'
                }
                ${hasReachedMaxPlayers || exceedsMaxAllowed || (team.ruleBlock && currentPlayer) ? 'opacity-50' : ''}
              `}
            >
              {bidding === team._id && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 rounded-xl z-10">
                  <div className="animate-spin rounded-full h-5 w-5 sm:h-6 sm:w-6 border-b-2 border-white" />
                </div>
              )}

              <div className="flex items-center gap-2 mb-2">
                {/* Team Logo */}
                <TeamLogo
                  name={team.name}
                  logoUrl={team.logoUrl}
                  primaryColor={team.colorPrimary}
                  size="sm"
                />

                <div className="flex-1 min-w-0">
                  <span className="font-semibold text-xs sm:text-sm truncate block">
                    {team.name}
                  </span>
                </div>

                {isCurrentBidder && (
                  <Gavel className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-yellow-500 shrink-0" />
                )}
              </div>

              <RuleStatusLine status={team.ruleStatus} className="mb-2" />
              {team.ruleBlock && currentPlayer && !hasReachedMaxPlayers && (
                <p className="text-[10px] text-red-400 mb-1">{team.ruleBlock}</p>
              )}

              {showMaxBid && (
                <p data-max-bid className="mb-1.5 flex items-baseline justify-between gap-1 text-[11px] sm:text-xs">
                  <span className="text-slate-400">Max bid</span>
                  <span className={cn('font-bold tabular-nums', maxBelowNextBid ? 'text-red-400' : 'text-emerald-400')}>
                    {formatCurrency(maxAllowedBid)}
                  </span>
                </p>
              )}
              {showMaxBid && maxBelowNextBid && (
                <p className="text-[10px] text-red-400 mb-1">Below the next bid of {formatCurrency(minBidForTeam)}</p>
              )}

              {/* Custom Bid Input */}
              {currentPlayer && !hasReachedMaxPlayers && (
                <div
                  className="relative"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">₹</span>
                  <AmountInput
                    aria-label={`Custom bid for ${team.name}`}
                    value={customAmount > 0 ? customAmount : undefined}
                    onValueChange={(n) => setCustomBidAmount(team._id, n ?? 0)}
                    className={`pl-6 pr-2 py-1 h-8 text-xs bg-slate-900 border-slate-600 text-white w-full ${exceedsMaxAllowed ? 'border-red-500' : ''}`}
                    disabled={!currentPlayer || hasReachedMaxPlayers}
                  />
                </div>
              )}

              {/* Validation Messages */}
              {currentPlayer && !hasReachedMaxPlayers && customAmount > 0 && (
                <div className="mt-1">
                  {customAmount < minBidForTeam && (
                    <p className="text-[10px] text-red-400">Min: {formatCurrency(minBidForTeam)}</p>
                  )}
                  {exceedsMaxAllowed && team.playersNeeded && team.playersNeeded > 1 && (
                    <p className="text-[10px] text-red-400">
                      Max: {formatCurrency(maxAllowedBid)} (need {team.playersNeeded} players)
                    </p>
                  )}
                  {!exceedsMaxAllowed && customAmount > team.purseRemaining && (
                    <p className="text-[10px] text-red-400">Exceeds purse limit</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
