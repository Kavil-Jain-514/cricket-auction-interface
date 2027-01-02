"use client";

import { useState } from 'react';
import { useMutation } from 'convex/react';
import { toast } from 'sonner';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, formInputCls } from '@/components/ui/form-modal';
import { formatAuctionTime, fromIndiaInput, toIndiaInput } from '@/lib/indiaTime';
import { getErrorMessage } from '@/lib/utils';

/**
 * When the auction starts, in India time, saved on its own. Owners only;
 * tournaments:setAuctionTime re-checks. The "registration approved" WhatsApp
 * message tells players this time, and players still in the pool get an
 * auction-day reminder 3 hours before it unless the owner switches it off.
 */
export function AuctionTimeEditor({
  tournamentId,
  auctionAt,
  reminderOff,
}: {
  tournamentId: Id<"tournaments">;
  auctionAt?: number;
  reminderOff?: boolean;
}) {
  const setAuctionTime = useMutation(api.tournaments.setAuctionTime);
  const setAuctionReminder = useMutation(api.tournaments.setAuctionReminder);
  const [reminder, setReminder] = useState(!reminderOff);
  const [value, setValue] = useState(toIndiaInput(auctionAt));
  const [saved, setSaved] = useState(auctionAt);
  const [saving, setSaving] = useState(false);

  const typed = fromIndiaInput(value);
  const invalid = value.trim() !== '' && typed === null;
  const unchanged = (typed ?? undefined) === saved;

  const save = async (next: number | null) => {
    setSaving(true);
    try {
      await setAuctionTime({ tournamentId, auctionAt: next });
      setSaved(next ?? undefined);
      setValue(toIndiaInput(next ?? undefined));
      toast.success(next === null ? 'Auction time cleared.' : 'Auction time saved.');
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleReminder = async (enabled: boolean) => {
    setReminder(enabled);
    try {
      await setAuctionReminder({ tournamentId, enabled });
      toast.success(enabled ? 'Auction-day reminder on.' : 'Auction-day reminder off.');
    } catch (err) {
      setReminder(!enabled);
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <>
    <Field
      label="Auction date & time (India time)"
      htmlFor="auctionAt"
      error={invalid ? 'Choose a date and a time.' : undefined}
      hint={`Sent to players when their registration is approved: ${formatAuctionTime(typed ?? undefined)}.`}
      className="mt-3"
    >
      <div className="flex flex-wrap gap-2">
        <Input
          id="auctionAt"
          type="datetime-local"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className={`${formInputCls} min-w-0 flex-1`}
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => save(typed)}
          disabled={saving || typed === null || unchanged}
          className="h-11 shrink-0"
        >
          {saving ? 'Saving…' : 'Save time'}
        </Button>
        {saved !== undefined && (
          <Button type="button" variant="ghost" onClick={() => save(null)} disabled={saving} className="h-11 shrink-0">
            Clear
          </Button>
        )}
      </div>
    </Field>
    <label className="mt-2 flex items-start gap-3 rounded-lg border border-slate-700 bg-slate-800/40 p-3">
      <input
        type="checkbox"
        checked={reminder}
        onChange={(e) => toggleReminder(e.target.checked)}
        className="mt-0.5 h-4 w-4 accent-blue-600"
      />
      <span>
        <span className="block text-sm font-medium">Auction-day WhatsApp reminder</span>
        <span className="block text-xs text-slate-400">
          3 hours before the auction, players still in the pool get &quot;the auction is today&quot; with the live link. One message per player.
        </span>
      </span>
    </label>
    </>
  );
}
