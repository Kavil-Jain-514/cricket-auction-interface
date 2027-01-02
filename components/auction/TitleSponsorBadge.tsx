import { ImgWithFallback } from '@/components/ui/img-with-fallback';
import { splitTitleSponsors } from '@/lib/sponsors';
import { optimizeImageUrl } from '@/lib/utils';

type Sponsor = { name: string; type?: string; logoUrl?: string };

/**
 * The title sponsor in the live auction header: a white logo tile in a gold
 * frame under a small gold label. Nothing without a title sponsor
 * (lib/sponsors.ts) or while the branding loads.
 */
export function TitleSponsorBadge({ sponsors, className }: { sponsors: Sponsor[] | undefined; className?: string }) {
  const sponsor = splitTitleSponsors(sponsors ?? []).title[0];
  if (!sponsor) return null;
  const type = sponsor.type?.trim() || 'Title Sponsor';
  return (
    <div data-title-sponsor title={sponsor.name} className={`flex flex-col items-center gap-0.5 ${className ?? ''}`}>
      <span className="text-[9px] font-bold uppercase leading-none tracking-[0.15em] text-amber-300 sm:text-[10px]">{type}</span>
      <div className="flex h-9 w-24 items-center justify-center rounded-lg bg-white px-2 py-1 ring-2 ring-amber-400 shadow-md shadow-amber-500/30 sm:h-11 sm:w-32">
        <ImgWithFallback
          src={sponsor.logoUrl ? optimizeImageUrl(sponsor.logoUrl, 320) : undefined}
          alt={sponsor.name}
          className="h-full w-full object-contain"
          fallback={<span className="truncate text-xs font-bold text-slate-800 sm:text-sm">{sponsor.name}</span>}
        />
      </div>
    </div>
  );
}
