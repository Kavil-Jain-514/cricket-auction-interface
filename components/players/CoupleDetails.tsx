import { coupleMemberGenders, coupleMemberNames, coupleTypeLabel } from '@/lib/couple';
import { coupleRank, isMergedCouple } from '@/convex/coupleEntries';
import { cn } from '@/lib/utils';

interface Member {
  role?: string | string[];
  battingBowlingHand?: string;
  age?: number;
  ranking?: number;
  jerseyNumber?: number;
  tshirtSize?: string;
  phoneNumber?: string;
}

/** The second member: a merged couple (players:mergeCouple) also carries its name, photo and gender. */
interface PartnerMember extends Member {
  name?: string;
  photoUrl?: string;
  gender?: 'male' | 'female';
}

interface CoupleDetailsProps {
  /** A player or registration: its own fields are the first member (male, for a registered couple). Photos: PlayerPhotos. */
  player: Member & { name?: string; gender?: 'male' | 'female'; partner?: PartnerMember };
  /** One short line per member, for tight spaces (overlay, cards). */
  compact?: boolean;
  /** Admin views: show both members' phones. */
  showPhones?: boolean;
  className?: string;
}

function memberParts(m: Member, compact: boolean, showPhone: boolean): string[] {
  const hand = m.battingBowlingHand ? (m.battingBowlingHand.startsWith('Left') ? (compact ? 'LH' : 'Left-handed') : compact ? 'RH' : 'Right-handed') : '';
  return [
    coupleTypeLabel(m.role),
    hand,
    m.age ? (compact ? `${m.age}y` : `${m.age} yrs`) : '',
    m.ranking !== undefined ? `Rk ${m.ranking}` : '',
    compact ? '' : m.jerseyNumber !== undefined ? `#${m.jerseyNumber}` : '',
    compact ? '' : (m.tshirtSize ?? ''),
    showPhone ? (m.phoneNumber ?? '') : '',
  ].filter(Boolean);
}

/**
 * The two members of a couple. A registered couple is labelled Male / Female.
 * A merged couple (players:mergeCouple: its partner has a name) is labelled
 * by name, with no gender tag: solo entries' genders aren't reliably
 * recorded. Renders nothing for a solo player.
 */
export function CoupleDetails({ player, compact = false, showPhones = false, className }: CoupleDetailsProps) {
  const partner = player.partner;
  if (!partner) return null;
  const merged = isMergedCouple({ partner });
  const genders = coupleMemberGenders(player);
  const names = player.name ? coupleMemberNames({ name: player.name, partner }) : null;
  const rows = merged
    ? [
        { key: 'first', label: names?.first ?? 'Player 1', className: 'text-white', parts: memberParts(player, compact, showPhones) },
        { key: 'second', label: partner.name ?? 'Player 2', className: 'text-white', parts: memberParts(partner, compact, showPhones) },
      ]
    : [
        { key: 'first', label: genders.first, className: 'text-sky-300', parts: memberParts(player, compact, showPhones) },
        { key: 'second', label: genders.second, className: 'text-pink-300', parts: memberParts(partner, compact, showPhones) },
      ];
  // Both members' ranks added up (never stored: edit a member's rank).
  const rank = coupleRank(player);
  return (
    <dl className={cn(compact ? 'space-y-0.5 text-xs' : 'space-y-1 text-sm', className)}>
      {rows.map((row) => (
        <div key={row.key} className="flex min-w-0 items-center gap-1.5">
          <dt className={cn('min-w-0 shrink-0 truncate font-semibold', merged && 'max-w-[45%]', row.className)}>{row.label}</dt>
          <dd className="min-w-0 truncate text-slate-300">{row.parts.join(' · ') || '—'}</dd>
        </div>
      ))}
      {rank !== undefined && (
        <div className="flex min-w-0 items-center gap-1.5">
          <dt className="shrink-0 font-semibold text-amber-300">Couple rank</dt>
          <dd className="font-bold text-amber-200">{rank}</dd>
        </div>
      )}
    </dl>
  );
}
