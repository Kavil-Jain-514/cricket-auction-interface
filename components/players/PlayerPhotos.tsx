"use client";

import { PlayerAvatar, playerAvatarBoxClass, type PlayerAvatarSize } from '@/components/ui/player-avatar';
import { coupleMemberNames } from '@/lib/couple';
import { HALF_PHOTO_ASPECT } from '@/lib/playerPhoto';
import { cn } from '@/lib/utils';

interface PlayerPhotosProps {
  /** A player; a merged couple's partner carries its own name and photo. */
  player: {
    name: string;
    photoUrl?: string | null;
    partner?: { name?: string; photoUrl?: string };
  };
  size?: PlayerAvatarSize;
  /** Sizing and shape for the whole box, as PlayerAvatar's className. */
  className?: string;
  showBorder?: boolean;
  priority?: boolean;
  /** Each player's name along the bottom of their half. Default: from `xl` up. */
  captions?: boolean;
}

const CAPTION_TEXT: Partial<Record<PlayerAvatarSize, string>> = {
  xl: 'text-[10px] px-1 pb-0.5 pt-3',
  '2xl': 'text-sm px-1.5 pb-1 pt-5',
  '3xl': 'text-xl sm:text-2xl px-2 pb-2 pt-10',
};

/**
 * A player's photo. A couple merged from two solo players (players:mergeCouple)
 * shows both players' photos side by side in the same box, each with its
 * name and its face kept in view (face-cropped to the half's shape, or shown
 * whole if it can't be). Anyone else, including a couple that registered together (one photo),
 * is a single PlayerAvatar as before.
 */
export function PlayerPhotos({ player, size = 'md', className, showBorder = true, priority = false, captions }: PlayerPhotosProps) {
  const partner = player.partner;
  if (!partner?.name) {
    return <PlayerAvatar name={player.name} photoUrl={player.photoUrl} size={size} className={className} showBorder={showBorder} priority={priority} />;
  }

  const firstName = coupleMemberNames({ name: player.name, partner })?.first ?? player.name;
  const members = [
    { key: 'first', name: firstName, photoUrl: player.photoUrl },
    { key: 'second', name: partner.name, photoUrl: partner.photoUrl },
  ];
  const caption = (captions ?? size in CAPTION_TEXT) ? CAPTION_TEXT[size] ?? CAPTION_TEXT.xl : undefined;

  return (
    <div
      data-couple-photos
      className={cn(
        'relative grid grid-cols-2 grid-rows-1 gap-0.5 overflow-hidden rounded-lg bg-slate-900 shrink-0',
        playerAvatarBoxClass(size, showBorder),
        className,
      )}
    >
      {members.map((m) => (
        <div key={m.key} className="relative min-h-0 min-w-0">
          <PlayerAvatar
            name={m.name}
            photoUrl={m.photoUrl}
            size={size}
            showBorder={false}
            priority={priority}
            // Keep each face in view: crop around it to the half's tall shape,
            // or show a photo that can't be face-cropped whole.
            cropAspect={HALF_PHOTO_ASPECT}
            wholeIfUncropped
            className="h-full! w-full! rounded-none!"
          />
          {caption && (
            <span
              className={cn(
                'pointer-events-none absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/85 to-transparent text-center font-semibold text-white',
                caption,
              )}
            >
              {m.name}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
