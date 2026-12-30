'use client';

import { usePathname } from 'next/navigation';
import { linkSegment } from '@/lib/tournamentLinkRouting';

/**
 * The tournament part of the address bar (its link name, or the id when it
 * has none), falling back to `fallback`. Links built from it match what the
 * visitor sees: /tournament/ipl-2027/teams links to /register/ipl-2027.
 */
export function useLinkSegment(prefix: 'register' | 'results' | 'tournament' | 'auction', fallback: string): string {
  return linkSegment(usePathname(), prefix) ?? fallback;
}
