"use client";

import { isCoupleFormat } from '@/lib/couple';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { Id } from '@/convex/_generated/dataModel';
import { bidTimerSeconds } from '@/convex/bidRules';
import { useBidCountdown } from '@/hooks/useBidCountdown';
import { playerAvatarSrc } from '@/components/ui/player-avatar';
import type { OverlayParams } from '@/lib/overlayParams';
import { OverlayStage, OverlayUnsoldBanner, STAGE_HEIGHT, STAGE_WIDTH } from './OverlayStage';
import { auctionProgress, startsUnsoldRound } from '@/lib/auctionProgress';
import { OverlayResult } from './OverlayResult';
import { useConnectionView } from '@/lib/useConnectionView';
import { useWakeLock } from '@/lib/wakeLock';

/** SOLD / UNSOLD result card length before returning to the layout. */
const STINGER_MS = 4000;
/** "Unsold Players Auction" banner length, once the last main-round stinger is done. */
const UNSOLD_BANNER_MS = 4000;
/** Longest we hold a new player back waiting for their photo. */
const PRELOAD_TIMEOUT_MS = 1500;

interface BroadcastOverlayProps extends OverlayParams {
  roomId: string;
}

/**
 * Stream overlay for an OBS / vMix Browser Source (1920x1080, transparent).
 * Public and session-free: it reads exactly the viewer's three shared queries
 * and never touches Clerk, so the venue PC needs no sign-in.
 */
export function BroadcastOverlay({ roomId, theme, safe }: BroadcastOverlayProps) {
  const auctionRoomId = roomId as Id<"auctionRooms">;

  // Same hot/cold split and args as the viewer page — no new queries.
  const liveData = useQuery(api.auctions.getLiveAuction, { auctionRoomId });
  const rosterData = useQuery(
    api.auctions.getAuctionRoster,
    liveData
      ? {
          tournamentId: liveData.auctionRoom.tournamentId,
          currentPlayerId: liveData.auctionRoom.currentPlayerId,
        }
      : 'skip',
  );
  const latestSaleEvent = useQuery(api.auctions.getLatestSaleEvent, { auctionRoomId });
  // Organisation logo and sponsors: identity-free and unchanged during an auction,
  // so kept out of the roster query that re-sends on every player.
  const branding = useQuery(
    api.tournaments.getBranding,
    liveData ? { tournamentId: liveData.auctionRoom.tournamentId } : 'skip',
  );

  useTransparentPage();
  useWakeLock(true);
  const stage = useStageFit();
  // On a stream a frozen price is worse than nothing: hide the card while
  // the socket has been down for a few seconds; it returns resynced.
  const connection = useConnectionView();
  const stale = connection.kind === 'reconnecting' && connection.secondsStale >= 3;
  const stinger = useSaleStinger(latestSaleEvent);
  const room = liveData?.auctionRoom;
  const unsoldBanner = useUnsoldRoundBanner(room?.auctionPhase, Boolean(stinger));

  const settings = rosterData?.tournament?.settings;
  const countdown = useBidCountdown({
    endsAt: liveData?.auctionRoom.bidTimerEndsAt,
    serverTime: liveData?.serverTime,
    status: liveData?.auctionRoom.status,
    pausedTimeRemaining: liveData?.auctionRoom.pausedTimeRemaining,
    timerSeconds: settings ? bidTimerSeconds(settings) : undefined,
    hasCurrentPlayer: Boolean(rosterData?.currentPlayer),
  });

  const player = useReadyPlayer(rosterData?.currentPlayer ?? null, '3xl');

  const teams = rosterData?.teams ?? [];
  const basePrice = player?.basePrice ?? settings?.basePrice ?? 100000;
  const recentBids = liveData?.recentBids ?? [];
  const leading = liveData?.currentBidTeam;

  return (
    <div data-broadcast-overlay className="fixed inset-0 overflow-hidden bg-transparent">
      <div className="relative" style={{ width: stage.width, height: stage.height, transform: `scale(${stage.scale})`, transformOrigin: 'top left' }}>
        {liveData && rosterData && !stinger && !stale && (
          <OverlayStage
            theme={theme}
            safe={safe}
            tournament={
              rosterData.tournament
                ? {
                    name: rosterData.tournament.name,
                    logoUrl: rosterData.tournament.logoUrl,
                    footerText: settings?.footerText,
                    organizationLogoUrl: branding?.organizationLogoUrl,
                    sponsors: branding?.sponsors,
                    couple: isCoupleFormat(settings?.format),
                  }
                : null
            }
            status={liveData.auctionRoom.status}
            player={player}
            basePrice={basePrice}
            currentBid={liveData.currentBidAmount ?? basePrice}
            isFirstBid={recentBids.length === 0}
            leadingTeam={leading ? { _id: leading._id, name: leading.name, logoUrl: leading.logoUrl, colorPrimary: leading.colorPrimary } : null}
            teams={teams.map((team) => ({
              _id: team._id,
              name: team.name,
              logoUrl: team.logoUrl,
              colorPrimary: team.colorPrimary,
              purseRemaining: team.purseRemaining,
              purseSpent: team.purseSpent,
              playerCount: team.playerCount,
              maxAllowedBid: team.maxAllowedBid,
              playersNeeded: team.playersNeeded,
              isSquadFull: team.isSquadFull,
              ruleBlock: team.ruleBlock,
            }))}
            maxPlayersPerTeam={settings?.maxPlayersPerTeam}
            countdown={countdown}
            soldPlayers={rosterData.soldPlayers}
            stats={rosterData.stats}
            progress={room ? auctionProgress(room, rosterData.stats) : null}
          />
        )}
        {unsoldBanner && liveData && (
          <OverlayUnsoldBanner
            theme={theme}
            playersUp={liveData.auctionRoom.unsoldRoundTotal ?? 0}
            couple={isCoupleFormat(settings?.format)}
          />
        )}
        {stinger && (
          <OverlayResult
            sold={stinger.sold}
            playerName={stinger.playerName}
            playerPhotoUrl={stinger.playerPhotoUrl}
            teamName={stinger.teamName}
            teamLogoUrl={stinger.teamLogoUrl}
            teamColor={stinger.teamColor}
            tournamentLogoUrl={rosterData?.tournament?.logoUrl}
            amount={stinger.amount}
          />
        )}
      </div>
    </div>
  );
}

/** OBS composites the page over video, so html and body must be see-through. */
function useTransparentPage() {
  useEffect(() => {
    const targets = [document.documentElement, document.body];
    const previous = targets.map((el) => el.style.background);
    targets.forEach((el) => { el.style.background = 'transparent'; });
    return () => targets.forEach((el, i) => { el.style.background = previous[i]; });
  }, []);
}

interface StageFit {
  scale: number;
  width: number;
  height: number;
}

/**
 * Fill the window edge to edge. Content is sized for a 1920x1080 stage and
 * scaled so that box fits; a window that isn't 16:9 (a wide projector, a
 * browser window) widens or heightens the stage instead of leaving a gap.
 * A 1920x1080 Browser Source is exactly 1920x1080 at scale 1.
 */
export function stageFit(windowWidth: number, windowHeight: number): StageFit {
  const scale = Math.min(windowWidth / STAGE_WIDTH, windowHeight / STAGE_HEIGHT);
  if (!(scale > 0)) return { scale: 1, width: STAGE_WIDTH, height: STAGE_HEIGHT };
  return { scale, width: windowWidth / scale, height: windowHeight / scale };
}

function useStageFit(): StageFit {
  const [fit, setFit] = useState<StageFit>({ scale: 1, width: STAGE_WIDTH, height: STAGE_HEIGHT });
  useEffect(() => {
    const update = () => setFit(stageFit(window.innerWidth, window.innerHeight));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return fit;
}

type SaleEvent = NonNullable<ReturnType<typeof useQuery<typeof api.auctions.getLatestSaleEvent>>>;

/**
 * The SOLD/UNSOLD stinger for STINGER_MS after each new sale event. Like the
 * viewer, the event already current on first load is recorded, not replayed.
 */
function useSaleStinger(event: SaleEvent | null | undefined): SaleEvent | null {
  const lastIdRef = useRef<string | null | undefined>(undefined);
  const [stinger, setStinger] = useState<SaleEvent | null>(null);

  useEffect(() => {
    if (event === undefined) return;
    const id = event?.eventId ?? null;
    if (lastIdRef.current === undefined) {
      lastIdRef.current = id;
      return;
    }
    if (!event || id === lastIdRef.current) return;
    // Deferred (as on the viewer page); the id is only marked shown once the
    // stinger actually starts, so a re-render in between can't swallow it.
    const show = setTimeout(() => {
      lastIdRef.current = id;
      setStinger(event);
    }, 0);
    return () => clearTimeout(show);
  }, [event]);

  useEffect(() => {
    if (!stinger) return;
    const hide = setTimeout(() => setStinger(null), STINGER_MS);
    return () => clearTimeout(hide);
  }, [stinger]);

  return stinger;
}

/**
 * The unsold-round banner, on the live switch from the main round into the
 * unsold round (not when the overlay is opened mid-round). It waits for the
 * last SOLD/UNSOLD stinger to finish, then shows for UNSOLD_BANNER_MS.
 */
function useUnsoldRoundBanner(phase: string | undefined, held: boolean): boolean {
  const prevRef = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [showing, setShowing] = useState(false);

  useEffect(() => {
    if (phase === undefined) return;
    const prev = prevRef.current;
    prevRef.current = phase;
    if (startsUnsoldRound(prev, phase)) {
      const queue = setTimeout(() => setPending(true), 0);
      return () => clearTimeout(queue);
    }
  }, [phase]);

  useEffect(() => {
    if (!pending || held) return;
    const show = setTimeout(() => {
      setPending(false);
      setShowing(true);
    }, 0);
    return () => clearTimeout(show);
  }, [pending, held]);

  useEffect(() => {
    if (!showing) return;
    const hide = setTimeout(() => setShowing(false), UNSOLD_BANNER_MS);
    return () => clearTimeout(hide);
  }, [showing]);

  return showing;
}

/**
 * Hold a newly presented player back until their photo is in the browser
 * cache (or PRELOAD_TIMEOUT_MS passes), so the stream never shows a card with
 * a blank photo popping in. The next player is picked at random server-side,
 * so the current one is the earliest image we can know about.
 */
function useReadyPlayer<P extends { _id: string; photoUrl?: string; partner?: { name?: string; photoUrl?: string } }>(
  player: P | null,
  size: '3xl',
): P | null {
  const [readyId, setReadyId] = useState<string | null>(null);
  const playerId = player?._id ?? null;
  // A merged couple shows two photos (PlayerPhotos): wait for both.
  const src = playerAvatarSrc(player?.photoUrl, size);
  const partnerSrc = player?.partner?.name ? playerAvatarSrc(player.partner.photoUrl, size) : undefined;

  useEffect(() => {
    if (!playerId) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      setReadyId(playerId);
    };
    const srcs = [src, partnerSrc].filter((s): s is string => !!s);
    if (srcs.length === 0) {
      finish();
      return;
    }
    let pending = srcs.length;
    const loaded = () => {
      pending -= 1;
      if (pending === 0) finish();
    };
    const imgs = srcs.map((url) => {
      const img = new Image();
      img.onload = loaded;
      img.onerror = loaded;
      img.src = url;
      return img;
    });
    const fallback = setTimeout(finish, PRELOAD_TIMEOUT_MS);
    return () => {
      done = true;
      clearTimeout(fallback);
      for (const img of imgs) {
        img.onload = null;
        img.onerror = null;
      }
    };
  }, [playerId, src, partnerSrc]);

  return player && readyId === player._id ? player : null;
}
