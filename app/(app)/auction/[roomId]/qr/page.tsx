// app/(app)/auction/[roomId]/qr/page.tsx
"use client";

import { use, useSyncExternalStore } from 'react';
import { useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { AuctionQrScreen, auctionViewerUrl } from '@/components/auction/AuctionQrScreen';
import { useLinkSegment } from '@/hooks/useLinkSegment';

interface QrPageProps {
  params: Promise<{ roomId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const noSubscribe = () => () => {};

/**
 * Full-screen QR code of the public auction link, opened from the tournament
 * dashboard. ?tournament=<id> adds its name and logo (tournaments:getBranding,
 * identity-free); taken from the link rather than the room so this page does
 * not re-run on every bid.
 */
export default function AuctionQrPage({ params, searchParams }: QrPageProps) {
  const { roomId } = use(params);
  // The link as the address bar shows it: the tournament's link name when it has one.
  const auctionLink = useLinkSegment('auction', roomId);
  const { tournament } = use(searchParams);
  // getBranding checks the id itself: a mangled one just shows no branding.
  const tournamentId = typeof tournament === 'string' && tournament ? tournament : null;
  const branding = useQuery(api.tournaments.getBranding, tournamentId ? { tournamentId } : 'skip');
  // The origin is only known in the browser; render nothing on the server.
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  if (!origin) return null;
  return (
    <AuctionQrScreen
      url={auctionViewerUrl(origin, auctionLink)}
      tournament={branding ? { name: branding.name, logoUrl: branding.logoUrl } : null}
    />
  );
}
