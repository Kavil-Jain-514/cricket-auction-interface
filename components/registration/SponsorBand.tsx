import { ImgWithFallback } from '@/components/ui/img-with-fallback';
import { optimizeImageUrl } from '@/lib/utils';
import { splitTitleSponsors } from '@/lib/sponsors';

type Sponsor = { name: string; type?: string; logoUrl?: string };

/** Cloudinary widths for 1x / 2x / 3x screens; other hosts are used as-is. */
function logoSrcSet(url: string): string | undefined {
  if (!url.includes('res.cloudinary.com')) return undefined;
  return [240, 480, 720].map((w) => `${optimizeImageUrl(url, w)} ${w}w`).join(', ');
}

/** Up to two initials, for a sponsor whose logo is missing or broken. */
function monogram(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');
}

/**
 * Sponsors on the public registration form. A title sponsor (lib/sponsors.ts)
 * comes first, full width in a gold frame with a larger logo. The rest follow
 * under "Supported by", large: each sponsor's type
 * ("Title Sponsor") sits above its tile and its name below (one line each,
 * the full text in the tooltip), and tiles are 96px
 * tall on phones and 144px from sm up, logos contained (never stretched) on a
 * light tile so dark and transparent logos both read. Phones get one
 * swipeable row so the form stays near the top; wider screens get a wrapping
 * grid. A missing or broken logo shows the sponsor's initials. Names are
 * required on save (convex/validation.ts normalizeSponsors); a blank one just
 * has no caption.
 */
export function SponsorBand({ sponsors }: { sponsors: Sponsor[] }) {
  if (sponsors.length === 0) return null;
  const { title, others } = splitTitleSponsors(sponsors);
  // One sponsor (besides any title sponsor) sits centred, not at the start of a row.
  const single = others.length === 1;
  return (
    <section aria-label="Sponsors" className="border-t border-white/10 bg-black/20 px-4 py-4 sm:px-5">
      {title.map((s, i) => (
        <TitleSponsorTile key={`title-${i}-${s.name}`} sponsor={s} className={i > 0 ? 'mt-3' : undefined} />
      ))}
      {others.length > 0 && (
        <>
          <h2 className={`mb-3 text-center text-xs font-semibold uppercase tracking-widest text-slate-400 ${single ? '' : 'sm:text-left'} ${title.length > 0 ? 'mt-4' : ''}`}>
            Supported by
          </h2>
          <ul
            data-single-sponsor={single ? '' : undefined}
            className={
              single
                ? 'flex justify-center'
                : '-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:thin] sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] sm:overflow-visible sm:px-0'
            }
          >
            {others.map((s, i) => {
              const name = s.name.trim();
              const type = s.type?.trim();
              return (
                <li key={`${i}-${name}`} className={single ? 'w-48 sm:w-64' : 'w-40 shrink-0 snap-start sm:w-auto'}>
                  {type && (
                    <p title={type} className="mb-1.5 truncate px-1 text-center text-[11px] font-semibold uppercase tracking-wider text-blue-300 sm:text-xs">
                      {type}
                    </p>
                  )}
                  <div className="flex h-24 items-center justify-center rounded-xl bg-white p-3 shadow-sm ring-1 ring-black/5 sm:h-36 sm:p-4">
                    <ImgWithFallback
                      src={s.logoUrl ? optimizeImageUrl(s.logoUrl, 480) : undefined}
                      srcSet={s.logoUrl ? logoSrcSet(s.logoUrl) : undefined}
                      sizes="(min-width: 640px) 13rem, 10rem"
                      alt={name ? `${name} logo` : 'Sponsor logo'}
                      // The first row is near the top of the page; the rest load as they scroll in.
                      loading={i < 4 ? 'eager' : 'lazy'}
                      className="h-full w-full object-contain"
                      fallback={<span aria-hidden className="font-head text-3xl font-bold text-slate-400 sm:text-4xl">{monogram(name)}</span>}
                    />
                  </div>
                  {name && (
                    <p title={name} className="mt-1.5 truncate px-1 text-center text-xs font-semibold text-slate-200 sm:text-sm">
                      {name}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * The title sponsor, full width above the others: its type in gold, a tile
 * about twice the height of the rest inside a gold frame, and its name.
 */
function TitleSponsorTile({ sponsor, className }: { sponsor: Sponsor; className?: string }) {
  const name = sponsor.name.trim();
  const type = sponsor.type?.trim() || 'Title Sponsor';
  return (
    <div data-title-sponsor className={`rounded-2xl bg-linear-to-br from-amber-300 via-yellow-500 to-amber-600 p-0.5 shadow-lg shadow-amber-500/20 ${className ?? ''}`}>
      <div className="rounded-[0.9rem] bg-slate-950/90 px-3 pb-3 pt-2 sm:px-4 sm:pb-4">
        <p title={type} className="mb-2 truncate text-center text-xs font-bold uppercase tracking-[0.2em] text-amber-300 sm:text-sm">
          ★ {type} ★
        </p>
        <div className="flex h-36 items-center justify-center rounded-xl bg-white p-4 sm:h-52 sm:p-6">
          <ImgWithFallback
            src={sponsor.logoUrl ? optimizeImageUrl(sponsor.logoUrl, 720) : undefined}
            srcSet={sponsor.logoUrl ? logoSrcSet(sponsor.logoUrl) : undefined}
            sizes="(min-width: 672px) 40rem, 90vw"
            alt={name ? `${name} logo` : 'Title sponsor logo'}
            loading="eager"
            className="h-full w-full object-contain"
            fallback={<span aria-hidden className="font-head text-5xl font-bold text-slate-400 sm:text-6xl">{monogram(name)}</span>}
          />
        </div>
        {name && (
          <p title={name} className="mt-2 truncate text-center text-base font-bold text-white sm:text-lg">
            {name}
          </p>
        )}
      </div>
    </div>
  );
}
