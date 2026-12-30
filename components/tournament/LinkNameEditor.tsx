"use client";

import { useState } from 'react';
import { useMutation } from 'convex/react';
import { usePathname, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { validateLinkName } from '@/convex/linkNames';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, formInputCls } from '@/components/ui/form-modal';
import { getErrorMessage } from '@/lib/utils';

/**
 * The tournament's link name (/register/<name>, /auction/<name>, …), saved on
 * its own. Owners only; tournamentLinks:setLinkName re-checks everything.
 * Earlier links keep working and forward to the new one.
 */
export function LinkNameEditor({ tournamentId, slug }: { tournamentId: Id<"tournaments">; slug?: string }) {
  const setLinkName = useMutation(api.tournamentLinks.setLinkName);
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(slug ?? '');
  const [saving, setSaving] = useState(false);

  const typed = value.trim().toLowerCase();
  const error = typed ? validateLinkName(typed) : null;
  const unchanged = typed === (slug ?? '');
  const host = typeof window !== 'undefined' ? window.location.host : 'bid11pro.kaviljain.com';

  const save = async () => {
    setSaving(true);
    try {
      const saved = await setLinkName({ tournamentId, slug: typed });
      setValue(saved.slug);
      toast.success('Link updated. Old links still work.');
      // Show the new name in the address bar too.
      const current = /^\/tournament\/[^/]+/.exec(pathname ?? '');
      if (current) router.replace(pathname!.replace(current[0], `/tournament/${saved.slug}`));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Field
      label="Tournament link"
      htmlFor="linkName"
      error={error ?? undefined}
      hint={`Used in the registration, auction and results links: ${host}/register/${typed || '…'}. Old links keep working.`}
      className="mt-3"
    >
      <div className="flex gap-2">
        <Input
          id="linkName"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="e.g., indian-premier-league-2027"
          maxLength={60}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={formInputCls}
        />
        <Button type="button" variant="outline" onClick={save} disabled={saving || !typed || !!error || unchanged} className="h-11 shrink-0">
          {saving ? 'Saving…' : 'Save link'}
        </Button>
      </div>
    </Field>
  );
}
