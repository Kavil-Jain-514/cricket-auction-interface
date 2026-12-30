// app/(app)/auction/waiting/page.tsx
"use client";

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { linkSegment } from '@/lib/tournamentLinkRouting';
import { AuctionUnavailable } from '@/components/auction/AuctionUnavailable';
import { ImgWithFallback } from '@/components/ui/img-with-fallback';

/**
 * /auction/<link name> before the tournament has an auction room (proxy.ts
 * shows this page; the address bar keeps the link). It reloads by itself the
 * moment the organiser creates the room, which then opens the auction.
 */
export default function AuctionWaitingPage() {
  const segment = linkSegment(usePathname(), 'auction');
  const auction = useQuery(api.tournamentLinks.resolveAuction, segment && segment !== 'waiting' ? { ref: segment } : 'skip');
  const branding = useQuery(api.tournaments.getBranding, auction ? { tournamentId: auction.tournamentId } : 'skip');

  useEffect(() => {
    if (auction?.roomId) window.location.reload();
  }, [auction?.roomId]);

  if (auction === null || segment === 'waiting') return <AuctionUnavailable homeHref="/" />;

  return (
    <main className="flex min-h-screen items-center justify-center bg-linear-to-br from-slate-950 via-slate-900 to-slate-950 px-4 text-white">
      <div className="max-w-md space-y-4 text-center">
        {branding?.logoUrl && (
          <ImgWithFallback src={branding.logoUrl} alt="" className="mx-auto h-20 w-20 rounded-xl object-contain" fallback={null} />
        )}
        {branding?.name && <p className="text-sm font-semibold uppercase tracking-wide text-blue-300">{branding.name}</p>}
        <h1 className="text-2xl font-bold">The auction hasn&apos;t started yet</h1>
        <p className="text-slate-400">Keep this page open. It opens the auction by itself as soon as the organiser starts it.</p>
      </div>
    </main>
  );
}
