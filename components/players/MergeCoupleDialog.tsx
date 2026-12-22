"use client";

import { useMemo, useState, type FormEvent } from 'react';
import { useMutation } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { Doc, Id } from '@/convex/_generated/dataModel';
import { Check, Heart, Search } from 'lucide-react';
import { toast } from 'sonner';
import { FormModal } from '@/components/ui/form-modal';
import { Input } from '@/components/ui/input';
import { PlayerAvatar } from '@/components/ui/player-avatar';
import { GENDER_LABEL, coupleTypeLabel } from '@/lib/couple';
import { cn, getErrorMessage } from '@/lib/utils';

interface MergeCoupleDialogProps {
  /** Every player of the tournament (players:listByTournament, staff view). */
  players: Doc<"players">[];
  /** Captains can't be merged (they aren't auctioned). */
  captainPlayerIds: Set<Id<"players">>;
  onClose: () => void;
}

/** Solo players who can still be merged: pending and not a captain. */
function eligible(players: Doc<"players">[], captains: Set<Id<"players">>) {
  return players
    .filter((p) => !p.partner && p.auctionStatus === 'pending' && !captains.has(p._id))
    .sort((a, b) => (a.playerNumber ?? Infinity) - (b.playerNumber ?? Infinity));
}

/**
 * Couple tournaments: pick any two solo players (male-female, male-male or
 * female-female) to auction together as a couple (players:mergeCouple).
 * Player 1 keeps its row. Split undoes it from the card.
 */
export function MergeCoupleDialog({ players, captainPlayerIds, onClose }: MergeCoupleDialogProps) {
  const mergeCouple = useMutation(api.players.mergeCouple);
  const [firstId, setFirstId] = useState<Id<"players"> | null>(null);
  const [secondId, setSecondId] = useState<Id<"players"> | null>(null);
  const [loading, setLoading] = useState(false);

  const candidates = useMemo(() => eligible(players, captainPlayerIds), [players, captainPlayerIds]);
  const first = candidates.find((p) => p._id === firstId);
  const second = candidates.find((p) => p._id === secondId);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!first || !second) return;
    setLoading(true);
    try {
      await mergeCouple({ playerId: first._id, partnerPlayerId: second._id });
      toast.success(`${first.name} & ${second.name} will be auctioned as a couple`);
      onClose();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to merge players'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <FormModal
      icon={Heart}
      title="Merge into a couple"
      subtitle="Two solo players, auctioned together"
      onClose={onClose}
      onSubmit={handleSubmit}
      submitLabel={first && second ? `Merge ${first.name} & ${second.name}` : 'Merge'}
      loadingLabel="Merging…"
      loading={loading}
      submitDisabled={!first || !second}
      width="3xl"
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <PlayerPicker title="Player 1" players={candidates.filter((p) => p._id !== secondId)} selected={firstId} onSelect={setFirstId} />
          <PlayerPicker title="Player 2" players={candidates.filter((p) => p._id !== firstId)} selected={secondId} onSelect={setSecondId} />
        </div>
        <p className="text-xs text-slate-400">
          Any two players, whatever their gender. The couple keeps Player 1&apos;s number, category and
          base price. Only pending solo players are listed. You can split them again from the couple&apos;s card until
          they go to auction. Merging frees a player slot on your plan; splitting later needs a free one again.
        </p>
      </div>
    </FormModal>
  );
}

interface PlayerPickerProps {
  title: string;
  players: Doc<"players">[];
  selected: Id<"players"> | null;
  onSelect: (id: Id<"players">) => void;
}

function PlayerPicker({ title, players, selected, onSelect }: PlayerPickerProps) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q
    ? players.filter((p) => p.name.toLowerCase().includes(q) || String(p.playerNumber ?? '').includes(q))
    : players;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-semibold text-slate-200">
        {title} <span className="font-normal text-slate-500">({players.length})</span>
      </h3>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name or number"
          aria-label={`Search ${title.toLowerCase()} players`}
          className="h-10 pl-9 text-base md:text-sm"
        />
      </div>
      <div role="listbox" aria-label={`${title} player`} className="h-64 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/40 p-1 ipad-scroll">
        {shown.length === 0 ? (
          <p className="p-3 text-center text-sm text-slate-500">
            {players.length === 0 ? 'No pending solo players' : 'No match'}
          </p>
        ) : (
          shown.map((p) => {
            const on = p._id === selected;
            return (
              <button
                key={p._id}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => onSelect(p._id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition',
                  on ? 'bg-blue-600/25 ring-1 ring-blue-500' : 'hover:bg-slate-800',
                )}
              >
                <PlayerAvatar name={p.name} photoUrl={p.photoUrl} size="sm" className="shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-white">
                    {p.playerNumber != null && <span className="text-slate-500">#{p.playerNumber} </span>}
                    {p.name}
                  </span>
                  <span className="block truncate text-xs text-slate-400">
                    {[p.gender ? GENDER_LABEL[p.gender] : '', coupleTypeLabel(p.role), p.ranking !== undefined ? `Rk ${p.ranking}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {on && <Check className="h-4 w-4 shrink-0 text-blue-400" />}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
