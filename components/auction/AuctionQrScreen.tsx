"use client";

import { useEffect, useState } from 'react';
import { Copy, Trophy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ImgWithFallback } from '@/components/ui/img-with-fallback';
import { getErrorMessage } from '@/lib/utils';

/**
 * The public auction page: what the QR code and "Copy link" share. `link` is
 * the tournament's link name, or the room id for a tournament without one.
 */
export function auctionViewerUrl(origin: string, link: string): string {
  return `${origin}/auction/${link}`;
}

/**
 * The auction link as a full-screen QR code, for a projector or TV on auction
 * day so the audience can scan it. White background so any phone camera reads it.
 */
export function AuctionQrScreen({
  url,
  tournament,
}: {
  url: string;
  /** Name and logo above the code; left out while loading or when unknown. */
  tournament?: { name: string; logoUrl?: string } | null;
}) {
  const [qr, setQr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Loaded on demand so the QR encoder stays out of other pages' bundles.
    // SVG so it stays sharp at any screen size.
    import('qrcode')
      .then((QRCode) => QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }))
      .then((svg) => !cancelled && setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`))
      .catch(() => !cancelled && setQr(null));
    return () => {
      cancelled = true;
    };
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Auction link copied to clipboard');
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to copy link'));
    }
  };

  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-6 bg-white p-6 text-slate-900" data-auction-qr>
      {tournament && (
        <div className="flex max-w-full items-center gap-4 sm:gap-6" data-qr-tournament>
          <ImgWithFallback
            src={tournament.logoUrl}
            alt={`${tournament.name} logo`}
            className="h-16 w-16 shrink-0 rounded-2xl object-contain sm:h-24 sm:w-24"
            fallback={<Trophy className="h-16 w-16 shrink-0 text-yellow-500 sm:h-24 sm:w-24" aria-hidden />}
          />
          <p className="min-w-0 text-3xl font-extrabold leading-tight wrap-break-word sm:text-5xl">{tournament.name}</p>
        </div>
      )}
      <h1 className={`text-center font-extrabold ${tournament ? 'text-2xl text-slate-600 sm:text-3xl' : 'text-3xl sm:text-5xl'}`}>
        Scan to watch the auction live
      </h1>
      <div className={`aspect-square ${tournament ? 'w-[min(80vw,58dvh)]' : 'w-[min(80vw,70dvh)]'}`}>
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt="QR code for the live auction link" className="h-full w-full" />
        ) : (
          <div className="h-full w-full animate-pulse rounded-xl bg-slate-200 motion-reduce:animate-none" aria-hidden />
        )}
      </div>
      <p className="max-w-full break-all text-center font-mono text-base text-slate-600 sm:text-xl">{url}</p>
      <Button type="button" variant="outline" className="min-h-11 border-slate-300 text-slate-700 hover:bg-slate-100" onClick={copy}>
        <Copy className="h-4 w-4" /> Copy link
      </Button>
    </main>
  );
}
