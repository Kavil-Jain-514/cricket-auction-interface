"use client";

import { useState } from 'react';
import { useMutation } from 'convex/react';
import { ChevronDown, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/convex/_generated/api';
import { Doc, Id } from '@/convex/_generated/dataModel';
import { Button } from '@/components/ui/button';
import { AmountInput } from '@/components/ui/amount-input';
import { formatCurrency, getErrorMessage } from '@/lib/utils';

const MAX_PURSE = 1_000_000_000; // ₹100 Cr, as MAX_BASE_PURSE on the server

interface TeamPursesPanelProps {
  tournamentId: Id<'tournaments'>;
  basePurse: number;
  teams: Doc<'teams'>[];
  /** A room is live or paused: the server refuses changes, so lock the form. */
  locked: boolean;
}

/**
 * Couple tournaments: give each team its own purse (teams:setTeamPurses).
 * A team left at the base purse follows it, so a later base-purse change still
 * applies to that team. The server enforces every rule; the checks here only
 * say early what it would refuse.
 */
export function TeamPursesPanel({ tournamentId, basePurse, teams, locked }: TeamPursesPanelProps) {
  const setTeamPurses = useMutation(api.teams.setTeamPurses);
  const [open, setOpen] = useState(false);
  // Only the rows the organiser has touched; undefined = an emptied field.
  const [edits, setEdits] = useState<Record<string, number | undefined>>({});
  const [saving, setSaving] = useState(false);

  const shown = (team: Doc<'teams'>) => (team._id in edits ? edits[team._id] : (team.purse ?? basePurse));
  const errorFor = (team: Doc<'teams'>): string | null => {
    const value = shown(team);
    if (value === undefined || value <= 0) return 'Enter an amount above ₹0';
    if (value > MAX_PURSE) return 'At most ₹100Cr';
    if (value < team.purseSpent) return `Already spent ${formatCurrency(team.purseSpent)}`;
    return null;
  };

  // A purse equal to the base purse is saved as "follows the base purse".
  const changes = teams.flatMap((team) => {
    if (!(team._id in edits)) return [];
    const value = edits[team._id];
    const next = value === basePurse ? null : (value ?? null);
    return next === (team.purse ?? null) ? [] : [{ teamId: team._id, purse: next }];
  });
  const hasErrors = teams.some((team) => errorFor(team) !== null);
  const customCount = teams.filter((team) => team.purse !== undefined).length;

  const save = async () => {
    if (changes.length === 0 || hasErrors || locked) return;
    setSaving(true);
    try {
      await setTeamPurses({ tournamentId, purses: changes });
      toast.success(`Saved ${changes.length} team purse${changes.length === 1 ? '' : 's'}`);
      setEdits({});
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not save the team purses'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mb-6 rounded-xl border border-slate-700 bg-slate-900/60" aria-labelledby="team-purses-title">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="team-purses-body"
        className="flex w-full min-h-11 items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="flex items-center gap-2">
          <Wallet className="h-4 w-4 text-amber-400" />
          <span id="team-purses-title" className="font-semibold">Team purses</span>
          <span className="text-sm text-slate-400">
            {customCount === 0
              ? `All teams on the base purse (${formatCurrency(basePurse)})`
              : `${customCount} of ${teams.length} team${teams.length === 1 ? '' : 's'} on their own purse`}
          </span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div id="team-purses-body" className="space-y-4 border-t border-slate-700/60 px-4 py-4">
          <p className="text-sm text-slate-400">
            Give a team a bigger or smaller purse than the base purse of {formatCurrency(basePurse)}. Teams left on the
            base purse follow it if you change it in the tournament settings.
          </p>
          {locked && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
              Team purses are locked while the auction is running. Restart the auction to change them.
            </p>
          )}

          <ul className="divide-y divide-slate-800">
            {teams.map((team) => {
              const error = errorFor(team);
              const inputId = `team-purse-${team._id}`;
              const value = shown(team);
              return (
                <li key={team._id} className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-center">
                  <label htmlFor={inputId} className="min-w-0">
                    <span className="block truncate font-medium">{team.name}</span>
                    <span className="text-xs text-slate-400">
                      {team.purseSpent > 0 ? `Spent ${formatCurrency(team.purseSpent)}` : 'Nothing spent yet'}
                      {value !== undefined && value !== basePurse ? ' · own purse' : ' · base purse'}
                    </span>
                  </label>
                  <div>
                    <AmountInput
                      id={inputId}
                      value={value}
                      disabled={locked || saving}
                      aria-invalid={error !== null}
                      aria-describedby={error ? `${inputId}-error` : undefined}
                      onValueChange={(n) => setEdits((prev) => ({ ...prev, [team._id]: n }))}
                      className={error ? 'border-red-500' : undefined}
                    />
                    {error && (
                      <p id={`${inputId}-error`} className="mt-1 text-xs text-red-400">{error}</p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || saving || value === basePurse}
                    onClick={() => setEdits((prev) => ({ ...prev, [team._id]: basePurse }))}
                    className="min-h-11 border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white"
                  >
                    Use base purse
                  </Button>
                </li>
              );
            })}
          </ul>

          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving || Object.keys(edits).length === 0}
              onClick={() => setEdits({})}
              className="min-h-11 border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white"
            >
              Discard changes
            </Button>
            <Button type="button" disabled={locked || saving || hasErrors || changes.length === 0} onClick={save} className="min-h-11">
              {saving ? 'Saving…' : changes.length > 0 ? `Save ${changes.length} change${changes.length === 1 ? '' : 's'}` : 'Save'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
