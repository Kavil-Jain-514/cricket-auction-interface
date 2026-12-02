"use client";

import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/utils';

/** The public auction page for a room: what the QR code and "Copy link" share. */
export function auctionViewerUrl(origin: string, roomId: string): string {
  return `${origin}/auction/${roomId}`;
}

/**
 * The auction link as a full-screen QR code, for a projector or TV on auction
 * day so the audience can scan it. White background so any phone camera reads it.
 */
export function AuctionQrScreen({ url }: { url: string }) {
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
      <h1 className="text-center text-3xl font-extrabold sm:text-5xl">Scan to watch the auction live</h1>
      <div className="aspect-square w-[min(80vw,70dvh)]">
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
