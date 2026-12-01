"use client";

import { useEffect, useState } from 'react';
import { Trophy, Pause, Users, X } from 'lucide-react';
import { PlayerAvatar } from '@/components/ui/player-avatar';
import { TeamLogo } from '@/components/ui/team-logo';
import { ImgWithFallback } from '@/components/ui/img-with-fallback';
import { BidTimerRing } from '@/components/auction/BidTimerRing';
import type { BidCountdown } from '@/hooks/useBidCountdown';
import { formatCurrency, getRoleDisplay } from '@/lib/utils';
import type { OverlayParams } from '@/lib/overlayParams';
import { CoupleDetails } from '@/components/players/CoupleDetails';

export const STAGE_WIDTH = 1920;
export const STAGE_HEIGHT = 1080;

export interface OverlayTeam {
  _id: string;
  name: string;
  logoUrl?: string;
  colorPrimary: string;
  purseRemaining: number;
  purseSpent: number;
  playerCount: number;
}

export interface OverlayPlayer {
  _id: string;
  name: string;
  role?: string | string[];
  photoUrl?: string;
  playerNumber?: number;
  age?: number;
  battingBowlingHand?: string;
  ranking?: number;
  /** A couple's female member (couple tournaments); the fields above are the male member. */
  partner?: { role?: string[]; age?: number; battingBowlingHand?: string; ranking?: number };
}

export interface OverlaySponsor {
  name: string;
  logoUrl?: string;
}

export interface OverlaySale {
  _id: string;
  name: string;
  role?: string | string[];
  soldPrice?: number;
  teamId?: string;
}

/** Buys listed on the completion screen. */
const TOP_BUYS = 10;

export interface OverlayView extends OverlayParams {
  tournament: {
    name: string;
    logoUrl?: string;
    footerText?: string;
    // From the registration form (tournaments:getBranding).
    organizationLogoUrl?: string;
    sponsors?: OverlaySponsor[];
  } | null;
  status: string;
  player: OverlayPlayer | null;
  basePrice: number;
  currentBid: number;
  isFirstBid: boolean;
  leadingTeam: { name: string; logoUrl?: string; colorPrimary: string } | null;
  ticker: Array<{ id: string; teamName: string; teamColor: string; amount: number }>;
  teams: OverlayTeam[];
  /** Squad size, for the teams panel's "players bought" count. */
  maxPlayersPerTeam?: number;
  countdown: BidCountdown;
  /** For the completion screen. */
  soldPlayers: OverlaySale[];
  stats: { total: number; sold: number; unsold: number };
}

const THEMES = {
  dark: {
    panel: 'bg-slate-950/85 text-white border border-white/10 shadow-2xl',
    muted: 'text-slate-300',
    chip: 'bg-white/10 text-white',
    screen: 'bg-slate-950 text-white',
    bid: 'bg-linear-to-r from-yellow-500 to-orange-600 text-white',
  },
  light: {
    panel: 'bg-white/92 text-slate-900 border border-slate-900/10 shadow-2xl',
    muted: 'text-slate-600',
    chip: 'bg-slate-900/10 text-slate-900',
    screen: 'bg-slate-50 text-slate-900',
    bid: 'bg-linear-to-r from-yellow-400 to-orange-500 text-slate-950',
  },
} as const;

// Title-safe inset is 5% of each edge (96px x 54px at 1080p).
const SAFE_PADDING = 'px-24 py-14';
const DEFAULT_PADDING = 'px-12 py-8';

/** Sponsors on screen at once; more than this rotate in groups. */
const SPONSORS_PER_PAGE = 6;
const SPONSOR_ROTATE_MS = 8000;


/**
 * The broadcast stage (1920x1080, wider or taller to fill the window). Presentational apart from the teams panel
 * toggle: BroadcastOverlay owns the queries, preloading and the SOLD/UNSOLD card.
 */
export function OverlayStage(view: OverlayView) {
  const t = THEMES[view.theme];
  const [teamsOpen, setTeamsOpen] = useState(false);

  useEffect(() => {
    if (!teamsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTeamsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [teamsOpen]);

  if (view.status === 'completed') return <CompleteScreen view={view} />;

  return (
    <div
      className={`relative flex flex-col ${view.safe ? SAFE_PADDING : DEFAULT_PADDING}`}
      style={{ width: '100%', height: '100%' }}
    >
      {/* Logo | timer (full mode: above the card) | Teams */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-4">
        <Branding view={view} />
        <div className="col-start-2 self-center" data-header-timer>
          {view.mode === 'full' && view.player && <Ring countdown={view.countdown} size="lg" />}
        </div>
        {view.teams.length > 0 && (
          <button
            type="button"
            onClick={() => setTeamsOpen(true)}
            className={`col-start-3 justify-self-end inline-flex items-center gap-3 rounded-full px-6 py-3 text-2xl font-semibold cursor-pointer ${t.panel}`}
            data-teams-button
          >
            <Users className="w-7 h-7" /> Teams
          </button>
        )}
      </div>
      <div className="flex-1 min-h-0 flex flex-col justify-end">
        {view.mode === 'full' ? <FullLayout view={view} /> : <LowerThird view={view} />}
      </div>
      <Footer view={view} />
      {teamsOpen && <TeamsPanel view={view} onClose={() => setTeamsOpen(false)} />}
    </div>
  );
}

/** Sponsors bottom-centre; the footer text keeps the right-hand corner. */
function Footer({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  if (!view.tournament?.footerText && !view.tournament?.sponsors?.length) return null;
  return (
    <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-end gap-4">
      <SponsorStrip view={view} />
      {view.tournament.footerText && (
        <p className={`col-start-3 justify-self-end text-right rounded-full px-4 py-1 text-lg font-medium ${t.panel}`}>
          {view.tournament.footerText}
        </p>
      )}
    </div>
  );
}

/**
 * The console's "Auction Complete" data (AuctionCompleteScreen) laid out to fit
 * the stage: a stream can't scroll or click, so there are no actions. Full
 * screen in both modes.
 */
function CompleteScreen({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  const teamById = new Map(view.teams.map((team) => [team._id, team]));
  const topBuys = [...view.soldPlayers]
    .sort((a, b) => (b.soldPrice ?? 0) - (a.soldPrice ?? 0))
    .slice(0, TOP_BUYS);
  const bySpend = [...view.teams].sort((a, b) => b.purseSpent - a.purseSpent);
  const columns = bySpend.length <= 6 ? 1 : bySpend.length <= 14 ? 2 : 3;
  const stats = [
    { label: 'Players Sold', value: view.stats.sold },
    { label: 'Unsold', value: view.stats.unsold },
    { label: 'Total Players', value: view.stats.total },
  ];

  return (
    <div
      className={`flex flex-col gap-5 ${view.safe ? SAFE_PADDING : DEFAULT_PADDING} ${t.screen}`}
      style={{ width: '100%', height: '100%' }}
      data-auction-complete
    >
      <div className="flex items-center justify-between gap-8">
        <div className="flex items-center gap-5 min-w-0">
          <ImgWithFallback
            src={view.tournament?.logoUrl}
            alt=""
            className="w-24 h-24 object-contain rounded-2xl"
            fallback={<Trophy className="w-24 h-24 text-yellow-500" />}
          />
          <div className="min-w-0">
            <h1 className="text-6xl font-extrabold uppercase">Auction Complete</h1>
            <p className={`text-3xl font-semibold truncate ${t.muted}`}>{view.tournament?.name}</p>
          </div>
        </div>
        <dl className="flex gap-4">
          {stats.map((stat) => (
            <div key={stat.label} className={`flex flex-col-reverse items-center rounded-2xl px-8 py-3 ${t.chip}`}>
              <dt className={`text-lg font-semibold ${t.muted}`}>{stat.label}</dt>
              <dd className="text-5xl font-extrabold tabular-nums">{stat.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="flex-1 min-h-0 grid grid-cols-2 gap-8">
        <section className="min-h-0 flex flex-col gap-3">
          <h2 className="text-3xl font-bold">Top 10 Buys</h2>
          {topBuys.length === 0 && <p className={`text-2xl ${t.muted}`}>No players were sold</p>}
          <ol className="flex-1 min-h-0 grid grid-rows-10 gap-1.5">
            {topBuys.map((player, index) => {
              const team = player.teamId ? teamById.get(player.teamId) : undefined;
              return (
                <li
                  key={player._id}
                  className={`min-h-0 flex items-center gap-4 rounded-xl px-5 border-l-8 ${t.chip}`}
                  style={{ borderLeftColor: team?.colorPrimary ?? '#64748b' }}
                >
                  <span className="w-9 text-2xl font-extrabold tabular-nums">{index + 1}</span>
                  <span className="flex-1 min-w-0 truncate text-2xl font-bold">{player.name}</span>
                  <span className={`max-w-72 truncate text-xl ${t.muted}`}>{team?.name ?? 'Unknown'}</span>
                  <span className="w-44 text-right text-2xl font-extrabold tabular-nums">{formatCurrency(player.soldPrice ?? 0)}</span>
                </li>
              );
            })}
          </ol>
        </section>

        <section className="min-h-0 flex flex-col gap-3">
          <h2 className="text-3xl font-bold">Team Spending</h2>
          <div
            className="flex-1 min-h-0 grid gap-2 auto-rows-fr"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {bySpend.map((team) => (
              <div
                key={team._id}
                className={`min-h-0 flex items-center gap-3 rounded-xl px-4 border-l-8 ${t.chip}`}
                style={{ borderLeftColor: team.colorPrimary }}
              >
                <TeamLogo name={team.name} logoUrl={team.logoUrl} primaryColor={team.colorPrimary} size="md" />
                <div className="flex-1 min-w-0">
                  <p className="truncate text-2xl font-bold">{team.name}</p>
                  <p className={`text-lg ${t.muted}`}>{`${team.playerCount} players`}</p>
                </div>
                <div className="text-right tabular-nums">
                  <p className="text-xl font-extrabold">{`Spent ${formatCurrency(team.purseSpent)}`}</p>
                  <p className={`text-lg ${t.muted}`}>{`Left ${formatCurrency(team.purseRemaining)}`}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
      <Footer view={view} />
    </div>
  );
}

function Branding({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  if (!view.tournament) return null;
  return (
    <div className="flex items-center gap-4 self-start">
      <div className={`rounded-2xl p-2 ${t.panel}`}>
        <ImgWithFallback
          src={view.tournament.logoUrl}
          alt=""
          className="w-20 h-20 object-contain rounded-xl"
          fallback={<Trophy className="w-20 h-20 text-yellow-500" />}
        />
      </div>
      {view.tournament.organizationLogoUrl && (
        // White tile so dark and transparent logos both read on either theme.
        <div className="rounded-2xl bg-white p-2 shadow-2xl" data-org-logo>
          <ImgWithFallback
            src={view.tournament.organizationLogoUrl}
            alt="Organisation logo"
            className="w-20 h-20 object-contain rounded-xl"
            fallback={null}
          />
        </div>
      )}
      {view.status === 'paused' && (
        <span className={`inline-flex items-center gap-2 rounded-full px-5 py-2 text-2xl font-bold ${t.panel}`}>
          <Pause className="w-6 h-6" /> Paused
        </span>
      )}
    </div>
  );
}

/** The `page`-th group of `perPage` items, wrapping round; all of them when they fit in one. */
export function sponsorPage<T>(items: readonly T[], page: number, perPage: number): T[] {
  if (items.length <= perPage) return [...items];
  const pages = Math.ceil(items.length / perPage);
  const start = (page % pages) * perPage;
  return items.slice(start, start + perPage);
}

function useRotatingPage(count: number, perPage: number, ms: number): number {
  const [page, setPage] = useState(0);
  const rotates = count > perPage;
  useEffect(() => {
    if (!rotates) return;
    const id = setInterval(() => setPage((p) => p + 1), ms);
    return () => clearInterval(id);
  }, [rotates, ms]);
  return rotates ? page : 0;
}

/** "Supported by" above the sponsors' logos on white tiles, bottom-centre of the stage. */
function SponsorStrip({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  const sponsors = view.tournament?.sponsors ?? [];
  const page = useRotatingPage(sponsors.length, SPONSORS_PER_PAGE, SPONSOR_ROTATE_MS);
  if (sponsors.length === 0) return null;
  const shown = sponsorPage(sponsors, page, SPONSORS_PER_PAGE);
  return (
    <div
      className={`col-start-2 justify-self-center flex flex-col items-center gap-2 rounded-2xl px-5 pt-2 pb-4 ${t.panel}`}
      data-sponsor-strip
    >
      <span className={`text-base font-semibold uppercase tracking-widest ${t.muted}`}>Supported by</span>
      <ul className="flex items-center justify-center gap-4">
        {shown.map((sponsor, i) => (
          <li
            key={`${i}-${sponsor.name}`}
            title={sponsor.name}
            className="flex h-24 w-52 items-center justify-center rounded-xl bg-white px-4 py-2"
          >
            <ImgWithFallback
              src={sponsor.logoUrl}
              alt={sponsor.name}
              className="h-full w-full object-contain"
              fallback={<span className="line-clamp-2 text-center text-xl font-bold leading-tight text-slate-700">{sponsor.name}</span>}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Ring({ countdown, size }: { countdown: BidCountdown; size: 'md' | 'lg' }) {
  if (!countdown.enabled) return null;
  // Dark disc behind the ring so its white digits read on either theme.
  return (
    <div className="rounded-full bg-slate-900/90 p-1.5 shrink-0">
      <BidTimerRing countdown={countdown} size={size} />
    </div>
  );
}

function BidBlock({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  return (
    <div className={`rounded-2xl px-8 py-4 text-center ${t.bid}`}>
      <div className="text-lg font-semibold tracking-widest opacity-90">
        {view.isFirstBid ? 'STARTING PRICE' : 'CURRENT BID'}
      </div>
      <div className="text-7xl font-extrabold leading-none tabular-nums">
        {formatCurrency(view.currentBid)}
      </div>
    </div>
  );
}

function LeadingTeam({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  if (!view.leadingTeam || view.isFirstBid) return null;
  return (
    <div
      className={`flex items-center gap-3 rounded-xl pl-3 pr-5 py-2 border-l-8 ${t.chip}`}
      style={{ borderLeftColor: view.leadingTeam.colorPrimary }}
    >
      <TeamLogo name={view.leadingTeam.name} logoUrl={view.leadingTeam.logoUrl} primaryColor={view.leadingTeam.colorPrimary} size="md" />
      <span className="text-3xl font-bold">{view.leadingTeam.name}</span>
    </div>
  );
}

function Ticker({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  if (view.ticker.length === 0) return null;
  return (
    <ol className="flex flex-col gap-2 w-80" aria-label="Recent bids">
      {view.ticker.map((bid, i) => (
        <li
          key={bid.id}
          className={`flex items-center justify-between gap-3 rounded-lg px-4 py-2 text-xl ${t.chip} ${i === 0 ? 'font-bold' : `opacity-70 ${t.muted}`}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: bid.teamColor }} />
            <span className="truncate">{bid.teamName}</span>
          </span>
          <span className="tabular-nums">{formatCurrency(bid.amount)}</span>
        </li>
      ))}
    </ol>
  );
}

function PlayerChips({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  // A couple shows both members under the chips (CoupleDetails) instead.
  const player = view.player?.partner ? null : view.player;
  const role = player?.role ? getRoleDisplay(player.role).trim() : '';
  const chip = `rounded-full px-5 py-1.5 text-2xl ${t.chip}`;
  return (
    <div className="flex flex-wrap gap-3">
      {view.player?.playerNumber ? (
        <span className="rounded-full px-5 py-1.5 text-2xl font-extrabold bg-blue-600 text-white">#{view.player.playerNumber}</span>
      ) : null}
      {role && <span className={`${chip} font-semibold`}>{role}</span>}
      {player?.battingBowlingHand && <span className={chip}>{player.battingBowlingHand}</span>}
      {player?.age ? <span className={chip}>{`${player.age} yrs`}</span> : null}
      <span className={`rounded-full px-5 py-1.5 text-2xl ${t.chip}`}>{`Base ${formatCurrency(view.basePrice)}`}</span>
    </div>
  );
}

function StatusCard({ view, text }: { view: OverlayView; text: string }) {
  const t = THEMES[view.theme];
  return (
    <div className={`self-center rounded-2xl px-12 py-6 text-4xl font-bold ${t.panel}`}>{text}</div>
  );
}

function idleText(status: string): string | null {
  if (status === 'waiting') return 'Auction starting soon';
  return null;
}

function LowerThird({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  if (!view.player) {
    const text = idleText(view.status);
    return text ? <StatusCard view={view} text={text} /> : null;
  }
  return (
    <div className={`flex items-center gap-8 rounded-3xl p-6 ${t.panel}`} data-lower-third>
      <PlayerAvatar name={view.player.name} photoUrl={view.player.photoUrl} size="2xl" priority className="rounded-2xl w-56! h-56!" />
      <div className="flex-1 min-w-0 flex flex-col gap-4">
        <h1 className="text-6xl font-extrabold leading-none truncate">{view.player.name}</h1>
        <PlayerChips view={view} />
        <CoupleDetails player={view.player} compact className="text-2xl" />
        <LeadingTeam view={view} />
      </div>
      <BidBlock view={view} />
      <Ticker view={view} />
      <Ring countdown={view.countdown} size="lg" />
    </div>
  );
}

function FullLayout({ view }: { view: OverlayView }) {
  const t = THEMES[view.theme];
  const text = view.player ? null : idleText(view.status) ?? 'Next player coming up';
  return (
    <div className="flex-1 min-h-0 mt-6 flex items-stretch justify-center" data-full-layout>
      {view.player ? (
        // Half photo, half details; the timer sits above the card in the header.
        <div className={`w-full h-full grid grid-cols-2 gap-10 rounded-3xl p-8 ${t.panel}`}>
          <PlayerAvatar name={view.player.name} photoUrl={view.player.photoUrl} size="3xl" priority className="rounded-3xl w-full! h-full! min-h-0" />
          <div className="min-w-0 flex flex-col justify-center gap-6" data-player-details>
            <h1 className="text-7xl font-extrabold leading-tight line-clamp-2 wrap-break-word">{view.player.name}</h1>
            <PlayerChips view={view} />
            <CoupleDetails player={view.player} compact className="text-3xl" />
            <BidBlock view={view} />
            <LeadingTeam view={view} />
          </div>
        </div>
      ) : (
        <div className="self-center">
          <StatusCard view={view} text={text!} />
        </div>
      )}
    </div>
  );
}

function teamColumns(count: number): number {
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  if (count <= 16) return 4;
  return 5;
}

/** Full-screen team table, opened from the Teams button: players bought and purse left. */
export function TeamsPanel({ view, onClose }: { view: OverlayView; onClose: () => void }) {
  const t = THEMES[view.theme];
  const max = view.maxPlayersPerTeam;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="overlay-teams-title"
      className={`absolute inset-0 z-10 flex flex-col gap-8 ${view.safe ? SAFE_PADDING : DEFAULT_PADDING} ${t.screen}`}
      data-teams-panel
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="overlay-teams-title" className="text-5xl font-extrabold">
          {view.tournament?.name ? `${view.tournament.name} · Teams` : 'Teams'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className={`inline-flex items-center gap-2 rounded-full px-6 py-3 text-2xl font-semibold cursor-pointer ${t.chip}`}
          aria-label="Close teams"
        >
          <X className="w-7 h-7" /> Close
        </button>
      </div>
      <div
        className="flex-1 min-h-0 grid gap-5 auto-rows-fr"
        style={{ gridTemplateColumns: `repeat(${teamColumns(view.teams.length)}, minmax(0, 1fr))` }}
      >
        {view.teams.map((team) => (
          <div
            key={team._id}
            className={`min-h-0 flex flex-col justify-center gap-3 rounded-2xl px-6 py-4 border-l-8 ${t.chip}`}
            style={{ borderLeftColor: team.colorPrimary }}
          >
            <div className="flex items-center gap-4 min-w-0">
              <TeamLogo name={team.name} logoUrl={team.logoUrl} primaryColor={team.colorPrimary} size="lg" />
              <span className="text-3xl font-bold truncate">{team.name}</span>
            </div>
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className={`text-lg font-semibold tracking-wider ${t.muted}`}>PLAYERS</div>
                <div className="text-4xl font-extrabold tabular-nums">
                  {team.playerCount}{max ? <span className={`text-2xl font-semibold ${t.muted}`}>{` / ${max}`}</span> : null}
                </div>
              </div>
              <div className="text-right">
                <div className={`text-lg font-semibold tracking-wider ${t.muted}`}>PURSE LEFT</div>
                <div className="text-4xl font-extrabold tabular-nums">{formatCurrency(team.purseRemaining)}</div>
                <div className={`text-lg tabular-nums ${t.muted}`}>{`Spent ${formatCurrency(team.purseSpent)}`}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
