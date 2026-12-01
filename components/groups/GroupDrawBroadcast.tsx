"use client";

import { useMemo, useState } from 'react';
import { useQuery } from 'convex/react';
import { Shuffle } from 'lucide-react';
import { api } from '@/convex/_generated/api';
import { Id } from '@/convex/_generated/dataModel';
import { useWakeLock } from '@/lib/wakeLock';
import { GroupDrawReveal } from './GroupDrawReveal';

/**
 * The group draw for an OBS / vMix Browser Source. Public and session-free,
 * with nothing to click: a draw made while it is open plays the same ceremony
 * as the organiser's screen; one made earlier is shown finished.
 */
export function GroupDrawBroadcast({ tournamentId }: { tournamentId: string }) {
  const id = tournamentId as Id<"tournaments">;
  const draw = useQuery(api.groupDraws.getByTournament, { tournamentId: id });
  const teams = useQuery(api.teams.listByTournament, { tournamentId: id });
  const branding = useQuery(api.tournaments.getBranding, { tournamentId: id });
  useWakeLock(true);

  const teamsById = useMemo(() => new Map((teams ?? []).map((t) => [t._id, t])), [teams]);

  // Identifies the result, not the document: locking it must not replay.
  const result = draw === undefined
    ? undefined
    : (draw?.assignments.map((a) => `${a.teamId}:${a.slotLabel}`).join('|') ?? null);
  // What was there when the overlay opened (set once, during render).
  const [opening, setOpening] = useState<string | null | undefined>(undefined);
  if (opening === undefined && result !== undefined) setOpening(result);
  // Once anything changes, every later result is a new draw, even a repeat.
  const [changed, setChanged] = useState(false);
  if (!changed && opening !== undefined && result !== undefined && result !== opening) setChanged(true);

  // A stable array per result, so a lock doesn't restart the ceremony's order.
  const assignments = useStableByKey(result, draw?.assignments);

  if (draw === undefined || teams === undefined) return <div className="fixed inset-0 bg-slate-950" />;

  if (!draw || !assignments) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-6 bg-slate-950 text-white text-center px-12">
        <Shuffle className="w-24 h-24 text-purple-400" />
        <h1 className="text-5xl font-extrabold">{branding?.name}</h1>
        <p className="text-3xl text-slate-300">The group draw is starting soon</p>
      </div>
    );
  }

  return (
    <GroupDrawReveal
      key={result}
      broadcast
      startDone={!changed}
      title={branding?.name}
      assignments={assignments}
      teamsById={teamsById}
    />
  );
}

/** `value` as it was when `key` last changed. */
function useStableByKey<T>(key: unknown, value: T): T {
  const [held, setHeld] = useState({ key, value });
  if (held.key !== key) setHeld({ key, value });
  return held.key === key ? held.value : value;
}
