"use client";

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Radio, Copy, ExternalLink, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { overlayUrl, type OverlayTheme } from '@/lib/overlayParams';
import { openBroadcastWindow } from '@/lib/broadcastWindow';

interface BroadcastMenuProps {
  /** What follows /auction/ in the auction's link: its link name or room id. */
  auctionLink: string;
}

/** Console button + panel with the copyable OBS / vMix Browser Source URL. */
export function BroadcastMenu({ auctionLink }: BroadcastMenuProps) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<OverlayTheme>('dark');
  const [safe, setSafe] = useState(false);

  const url = () => overlayUrl(window.location.origin, auctionLink, { theme, safe });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url());
      toast.success('Overlay URL copied');
    } catch {
      toast.error('Could not copy — select the URL and copy it manually');
    }
  };

  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        variant="outline"
        size="lg"
        className="border-red-500/50 text-red-400 hover:bg-red-500/10 hover:text-red-300 h-10 sm:h-11 px-2.5 sm:px-4 text-sm touch-target"
        title="Broadcast overlay URL for OBS / vMix"
      >
        <Radio className="w-4 h-4 sm:w-5 sm:h-5 sm:mr-2" />
        <span className="hidden sm:inline">Broadcast</span>
      </Button>

      {/* Portalled to <body>: the console header's backdrop-blur would otherwise
          become the containing block for this fixed overlay and trap it there. */}
      {open && createPortal(
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-60 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="broadcast-title"
            className="bg-slate-900 border border-slate-700 rounded-xl max-w-2xl w-full p-6 my-auto text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 id="broadcast-title" className="text-xl font-bold flex items-center gap-2">
                <Radio className="w-5 h-5 text-red-400" /> Broadcast overlay
              </h2>
              <button onClick={() => setOpen(false)} className="p-2 hover:bg-slate-800 rounded-lg transition" aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-4 mb-5 text-sm">
              <label className="flex items-center gap-2">
                Theme
                <NativeSelect
                  value={theme}
                  onChange={(e) => setTheme(e.target.value as OverlayTheme)}
                  className="h-8 w-28"
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </NativeSelect>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={safe} onChange={(e) => setSafe(e.target.checked)} />
                Title-safe margins
              </label>
            </div>

            <div className="rounded-lg border border-slate-700 p-3 mb-6">
              <div className="flex items-center justify-between gap-2 mb-1">
                <p className="font-semibold">Full screen</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" onClick={copy}>
                    <Copy className="w-4 h-4" /> Copy URL
                  </Button>
                  <button
                    type="button"
                    onClick={() => openBroadcastWindow(url())}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-sm border border-slate-600 hover:bg-slate-800 cursor-pointer"
                  >
                    <ExternalLink className="w-4 h-4" /> Preview
                  </button>
                </div>
              </div>
              <p className="text-xs text-slate-400 mb-2">Large player photo and bid. A Teams button shows every team’s players and purse full screen.</p>
              <input
                readOnly
                value={url()}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-300"
                aria-label="Overlay URL"
              />
            </div>

            <div className="rounded-lg bg-slate-800/60 p-4 text-sm text-slate-300">
              <p className="font-semibold text-white mb-2">Add it to OBS</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>OBS → Sources → <b>+</b> → <b>Browser</b>.</li>
                <li>Paste the URL. Set <b>Width 1920</b> and <b>Height 1080</b>.</li>
                <li>Leave “Custom CSS” as is; the background is already transparent.</li>
                <li>Put the source above your camera. No sign-in is needed on the streaming PC.</li>
              </ol>
              <p className="mt-2 text-xs text-slate-400">vMix: Add Input → Web Browser, same URL and size.</p>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
