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
 * message tells players this time.
 */
export function AuctionTimeEditor({ tournamentId, auctionAt }: { tournamentId: Id<"tournaments">; auctionAt?: number }) {
  const setAuctionTime = useMutation(api.tournaments.setAuctionTime);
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

  return (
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
  );
}
