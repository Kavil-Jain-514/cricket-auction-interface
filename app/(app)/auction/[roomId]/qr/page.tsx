// app/(app)/auction/[roomId]/qr/page.tsx
"use client";

import { use, useSyncExternalStore } from 'react';
import { AuctionQrScreen, auctionViewerUrl } from '@/components/auction/AuctionQrScreen';

interface QrPageProps {
  params: Promise<{ roomId: string }>;
}

const noSubscribe = () => () => {};

/** Full-screen QR code of the public auction link, opened from the tournament dashboard. */
export default function AuctionQrPage({ params }: QrPageProps) {
  const { roomId } = use(params);
  // The origin is only known in the browser; render nothing on the server.
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  if (!origin) return null;
  return <AuctionQrScreen url={auctionViewerUrl(origin, roomId)} />;
}
