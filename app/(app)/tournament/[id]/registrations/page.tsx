"use client";

import { use, useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from 'convex/react';
import { ArrowLeft, Copy, AlertTriangle, FileSpreadsheet, ImageIcon, ListChecks, MessageCircle, RotateCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { reportAppError } from '@/lib/errorReports';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { Navbar } from '@/components/layout/Navbar';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { PlayerAvatar } from '@/components/ui/player-avatar';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { RegistrationDetailsModal } from '@/components/registration/RegistrationDetailsModal';
import { useTournamentRole } from '@/hooks/useTournamentRole';
import { getErrorMessage, getRoleDisplay } from '@/lib/utils';
import { formatRupees } from '@/convex/bidRules';
import { proofAwaitsCheck } from '@/convex/registrationPayment';
import { buildRegistrationRows, formatAnswer, sortByRegistered, type RegisteredOrder } from '@/lib/registrationsWorkbook';
import { formatSaleTime } from '@/lib/resultsWorkbook';
import { CoupleDetails } from '@/components/players/CoupleDetails';
import { GENDER_LABEL } from '@/lib/couple';
import { useLinkSegment } from '@/hooks/useLinkSegment';

type Status = 'pending_payment' | 'paid' | 'approved' | 'rejected';
const FILTERS: Array<{ key: Status | 'all'; label: string }> = [
  { key: 'paid', label: 'Ready for review' },
  { key: 'pending_payment', label: 'Awaiting payment' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
];
// Free registration: nothing to pay, so no payment states or tools.
const FREE_FILTERS: Array<{ key: Status | 'all'; label: string }> = [
  { key: 'paid', label: 'Waiting for approval' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
];
const PAYMENT_LABEL = { razorpay: 'paid online', qr: 'paid by QR', offline: 'paying offline' } as const;
const MESSAGE_KIND_LABEL = {
  registration_received: 'Confirmation',
  registration_approved: 'Approval',
  auction_reminder: 'Auction day',
  player_sold: 'Sold',
} as const;

const MESSAGE_STATUS = {
  queued: { label: 'sending', cls: 'bg-slate-800 text-slate-300' },
  sending: { label: 'sending', cls: 'bg-slate-800 text-slate-300' },
  sent: { label: 'sent', cls: 'bg-blue-500/15 text-blue-300' },
  delivered: { label: 'delivered', cls: 'bg-green-500/15 text-green-300' },
  failed: { label: 'failed', cls: 'bg-red-500/15 text-red-300' },
  skipped: { label: 'not sent', cls: 'bg-slate-800 text-slate-400' },
} as const;
const STATUS_LABEL: Record<Status, string> = {
  pending_payment: 'Awaiting payment',
  paid: 'Ready',
  approved: 'Approved',
  rejected: 'Rejected',
};

/**
 * Review of self-registrations by the tournament's owners and registration
 * admins: approve (creates the player) or reject. When registration is free
 * the payment states and tools are left out.
 */
export default function RegistrationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const tournamentId = id as Id<"tournaments">;
  // The link name in the address bar (or the id), for this page's links.
  const linkName = useLinkSegment('tournament', tournamentId);
  const { canManage, canReviewRegistrations: canReview, isLoading } = useTournamentRole(tournamentId);
  const tournament = useQuery(api.tournaments.getById, { id: tournamentId });
  const rows = useQuery(api.registrations.list, canReview ? { tournamentId } : 'skip');
  const form = useQuery(api.registrationForms.get, canReview ? { tournamentId } : 'skip');
  const messages = useQuery(api.notifications.listForTournament, canReview ? { tournamentId } : 'skip');
  const resendMessage = useMutation(api.notifications.resend);
  // WhatsApp messages per registration ("received", then "approved").
  // Registration messages carry the registration; the auction-day reminder
  // only the player, which an approved registration points to.
  const messagesByRegistration = useMemo(() => {
    const map = new Map<string, NonNullable<typeof messages>>();
    const add = (key: string, m: NonNullable<typeof messages>[number]) => map.set(key, [...(map.get(key) ?? []), m]);
    const registrationByPlayer = new Map<string, string>();
    for (const r of rows ?? []) if (r.playerId) registrationByPlayer.set(r.playerId, r._id);
    for (const m of messages ?? []) {
      if (m.registrationId) add(m.registrationId, m);
      else if (m.kind === 'auction_reminder' && m.playerId && registrationByPlayer.has(m.playerId)) add(registrationByPlayer.get(m.playerId)!, m);
    }
    return map;
  }, [messages, rows]);
  const labels = form?.labels ?? {};
  const approve = useMutation(api.registrations.approve);
  const reject = useMutation(api.registrations.reject);
  const unapprove = useMutation(api.registrations.unapprove);
  const unreject = useMutation(api.registrations.unreject);
  const bulkApprove = useMutation(api.registrations.bulkApprove);
  const markPaid = useMutation(api.registrations.markPaid);
  const clearPossibleDoublePayment = useMutation(api.registrations.clearPossibleDoublePayment);
  const setCategory = useMutation(api.registrations.setCategory);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [openId, setOpenId] = useState<Id<"registrations"> | null>(null);
  const categories = [...(tournament?.settings.categories ?? [])].sort((a, b) => a.order - b.order);
  const confirm = useConfirm();
  const [filter, setFilter] = useState<Status | 'all'>('paid');
  const [order, setOrder] = useState<RegisteredOrder>('newest');
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<{ id: Id<"registrations">; name: string } | null>(null);
  const [reason, setReason] = useState('');

  const fee = tournament?.settings.registrationFee ?? 0;
  const couple = tournament?.settings.format === 'couple';
  // Couple tournaments: a couple entry's fee (absent = the solo fee).
  const coupleFee = couple ? (tournament?.settings.coupleRegistrationFee ?? fee) : fee;
  // Simple mode: a free tournament with no unpaid entries left from when it charged.
  const free = fee === 0 && coupleFee === 0 && !(rows ?? []).some((r) => r.status === 'pending_payment' || r.paymentPending);
  const filters = free ? FREE_FILTERS : FILTERS;
  const sorted = useMemo(() => sortByRegistered(rows ?? [], order), [rows, order]);
  const shown = useMemo(() => sorted.filter((r) => filter === 'all' || r.status === filter || (filter === 'paid' && (proofAwaitsCheck(r) || r.possibleDoublePayment === true))), [sorted, filter]);
  // Looked up from the live list so the card follows approve/reject.
  const opened = openId ? (rows ?? []).find((r) => r._id === openId) : undefined;
  const readyCount = (rows ?? []).filter((r) => r.status === 'paid').length;
  const link = typeof window !== 'undefined' ? `${window.location.origin}/register/${linkName}` : '';

  const exportRows = async () => {
    if (!rows) return;
    try {
      const XLSX = await import('xlsx');
      const data = buildRegistrationRows(sorted, labels, { couple });
      const workbook = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet(data);
      sheet['!cols'] = data[0].map((_, col) => ({ wch: Math.min(40, Math.max(...data.map((r) => String(r[col] ?? '').length), 8) + 2) }));
      XLSX.utils.book_append_sheet(workbook, sheet, 'Registrations');
      const safeName = (tournament?.name ?? 'tournament').replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'tournament';
      XLSX.writeFile(workbook, `${safeName}_registrations.xlsx`);
    } catch (error) {
      reportAppError('xlsx:registrations', error);
      toast.error(getErrorMessage(error, 'Failed to export registrations'));
    }
  };

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Something went wrong'));
    } finally {
      setBusy(null);
    }
  };

  const handleBulk = async () => {
    if (!(await confirm({ title: `Approve all ${readyCount} ready registrations?`, description: 'Each becomes a pending player. Duplicates and plan limits are still checked.', confirmText: 'Approve all' }))) return;
    setBusy('bulk');
    try {
      // The server approves in batches; keep going from where the last one
      // stopped until nothing is left.
      let approved = 0;
      const failed: Array<{ name: string; reason: string }> = [];
      let after: number | undefined;
      for (;;) {
        const res = await bulkApprove({ tournamentId, after });
        approved += res.approved;
        failed.push(...res.failed);
        if (res.remaining === 0) break;
        after = res.after;
      }
      toast.success(`${approved} approved`);
      for (const f of failed.slice(0, 5)) toast.error(`${f.name}: ${f.reason}`);
      if (failed.length > 5) toast.error(`…and ${failed.length - 5} more couldn't be approved`);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Bulk approve failed'));
    } finally {
      setBusy(null);
    }
  };

  if (!isLoading && !canReview) {
    return (
      <div className="min-h-screen bg-slate-950 text-white">
        <Navbar />
        <p className="px-4 py-24 text-center text-slate-400">
          Only the tournament&apos;s owners and registration admins can review registrations. Ask an owner to add you as a registration admin.
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <Navbar />
      <main className="mx-auto max-w-5xl px-4 py-6 sm:py-8 space-y-5">
        <Link href={`/tournament/${linkName}`} className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-white">
          <ArrowLeft className="w-4 h-4" /> {tournament?.name ?? 'Tournament'}
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold">Registrations</h1>
            <p className="text-sm text-slate-400">
              Registration is {tournament?.settings.registrationOpen ? 'open' : 'closed'}
              {couple && (fee || coupleFee)
                ? ` · couple ${coupleFee ? formatRupees(coupleFee) : 'free'}, solo ${fee ? formatRupees(fee) : 'free'}`
                : fee ? ` · fee ${formatRupees(fee)}` : ' · free'}.
              {canManage && (
                <>
                  {' '}
                  <Link href={`/tournament/${linkName}/registration-form`} className="text-blue-300 underline-offset-2 hover:underline">
                    Change the fee or form
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => navigator.clipboard.writeText(link).then(() => toast.success('Registration link copied'))}
              className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white"
            >
              <Copy className="w-4 h-4" /> Copy form link
            </Button>
            {canManage && (
              <Button asChild variant="outline" className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">
                <Link href={`/tournament/${linkName}/registration-form`}>
                  <ListChecks className="w-4 h-4" /> Edit form &amp; share
                </Link>
              </Button>
            )}
            <Button variant="outline" onClick={exportRows} disabled={!rows || rows.length === 0} className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">
              <FileSpreadsheet className="w-4 h-4" /> Export (.xlsx)
            </Button>
            <Button onClick={handleBulk} disabled={readyCount === 0 || busy !== null}>Approve all ready ({readyCount})</Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter">
            {filters.map((f) => (
              <button key={f.key} role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)} className={`rounded-full px-3 py-1.5 text-sm ${filter === f.key ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}>
                {f.label}
              </button>
            ))}
          </div>
          <NativeSelect aria-label="Sort by registration time" value={order} onChange={(e) => setOrder(e.target.value as RegisteredOrder)} className="h-8 w-40">
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </NativeSelect>
        </div>

        <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900">
          {shown.map((r) => (
            <li
              key={r._id}
              onClick={(e) => {
                // Buttons, selects, links and the answers toggle keep their own action.
                if ((e.target as HTMLElement).closest('button, a, select, summary, input, textarea, label')) return;
                setOpenId(r._id);
              }}
              className="flex cursor-pointer flex-col sm:flex-row sm:items-center gap-3 p-4 transition-colors hover:bg-slate-800/40"
            >
              <PlayerAvatar name={r.name} photoUrl={r.photoUrl} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setOpenId(r._id)} className="font-semibold text-left hover:underline underline-offset-2">{r.name}</button>
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{free && r.status === 'paid' ? 'Waiting' : STATUS_LABEL[r.status]}</span>
                  {r.status === 'approved' && r.paymentPending && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">{proofAwaitsCheck(r) ? 'Check payment screenshot' : 'Payment pending'}</span>
                  )}
                  {r.possibleDoublePayment && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
                      <AlertTriangle className="w-3 h-3" /> Paid online and sent a QR screenshot: check for a double payment
                    </span>
                  )}
                  {r.duplicate && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
                      <AlertTriangle className="w-3 h-3" /> Possible duplicate
                    </span>
                  )}
                </div>
                {/* A couple: both members, with both phones (reviewers only). */}
                <CoupleDetails player={r} compact showPhones className="mt-0.5" />
                <div className="text-xs text-slate-400">
                  {(r.partner
                    ? []
                    : [getRoleDisplay(r.role), r.age ? `${r.age} yrs` : '', r.phoneNumber, r.gender ? GENDER_LABEL[r.gender] : '', r.ranking !== undefined ? `Rk ${r.ranking}` : '']
                  ).filter(Boolean).join(' · ')}
                  {r.consentWhatsApp ? ' · WhatsApp OK' : ''}
                  {!free && r.paymentMethod ? ` · ${proofAwaitsCheck(r) ? 'QR screenshot sent' : PAYMENT_LABEL[r.paymentMethod]}` : ''}
                  {!free && r.paymentRef ? ` (${r.paymentRef})` : ''}
                  {r.rejectReason ? ` · ${r.rejectReason}` : ''}
                </div>
                <div className="text-xs text-slate-500">Registered {formatSaleTime(r.createdAt)} IST</div>
                {(messagesByRegistration.get(r._id) ?? []).length > 0 && (
                  <ul className="mt-1 flex flex-wrap gap-1.5" aria-label={`WhatsApp messages to ${r.name}`}>
                    {(messagesByRegistration.get(r._id) ?? []).map((m) => (
                      <li key={m._id} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${MESSAGE_STATUS[m.status].cls}`} title={m.lastError}>
                        <MessageCircle className="h-3 w-3" aria-hidden />
                        {MESSAGE_KIND_LABEL[m.kind]}: {MESSAGE_STATUS[m.status].label}
                        {m.status === 'failed' && canManage && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => run(m._id, () => resendMessage({ notificationId: m._id }), 'Message queued again')}
                            className="ml-1 inline-flex items-center gap-0.5 font-semibold underline-offset-2 hover:underline"
                          >
                            <RotateCw className="h-3 w-3" aria-hidden /> Resend
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {r.answers && r.answers.values.length > 0 && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer text-xs font-medium text-blue-300 hover:text-blue-200">Answers ({r.answers.values.length})</summary>
                    <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
                      {r.answers.values.map((a) => {
                        const q = labels[a.questionId];
                        return (
                          <div key={a.questionId} className="contents">
                            <dt className="text-slate-400">{q?.label ?? 'Removed question'}{q?.archived ? ' (archived)' : ''}</dt>
                            <dd className="min-w-0 break-words text-slate-200">
                              {q?.type === 'file' && typeof a.value === 'string' ? (
                                <a href={a.value} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline">View image</a>
                              ) : (
                                formatAnswer(a.value, q?.type)
                              )}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </details>
                )}
              </div>
              {!free && r.paymentProofUrl && (
                <Button size="sm" variant="outline" onClick={() => setProofUrl(r.paymentProofUrl!)} className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">
                  <ImageIcon className="w-4 h-4" /> Screenshot
                </Button>
              )}
              {categories.length > 0 && r.status !== 'approved' && r.status !== 'rejected' && (
                <NativeSelect
                  aria-label={`Category for ${r.name}`}
                  value={r.categoryId ?? ''}
                  disabled={busy !== null}
                  onChange={(e) => run(r._id, () => setCategory({ registrationId: r._id, categoryId: e.target.value || undefined }), 'Category updated')}
                  className="h-8 w-40"
                >
                  <option value="">No category</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </NativeSelect>
              )}
              {(r.status === 'paid' || r.status === 'pending_payment') && (
                <div className="flex gap-2">
                  {r.status === 'pending_payment' && (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run(r._id, () => markPaid({ registrationId: r._id }), `${r.name}'s fee marked received`)} className="border-green-700 bg-green-900/30 text-green-300 hover:bg-green-800/50 hover:text-white">
                      Mark paid
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setReason(''); setRejecting({ id: r._id, name: r.name }); }} className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">
                    Reject
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    title={r.status === 'pending_payment' ? 'Not paid yet: approved with a Payment pending tag until the fee comes in.' : undefined}
                    onClick={() => run(r._id, () => approve({ registrationId: r._id }), r.status === 'pending_payment' ? `${r.name} added as a player (payment pending)` : `${r.name} added as a player`)}
                  >
                    Approve
                  </Button>
                </div>
              )}
              {r.status === 'approved' && (
                <div className="flex gap-2">
                  {r.paymentPending && (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run(r._id, () => markPaid({ registrationId: r._id }), `${r.name}'s fee marked received`)} className="border-green-700 bg-green-900/30 text-green-300 hover:bg-green-800/50 hover:text-white">
                      {proofAwaitsCheck(r) ? 'Confirm payment' : 'Mark paid'}
                    </Button>
                  )}
                  {r.possibleDoublePayment && (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run(r._id, () => clearPossibleDoublePayment({ registrationId: r._id }), `${r.name}'s screenshot marked checked`)} className="border-amber-700 bg-amber-900/30 text-amber-200 hover:bg-amber-800/50 hover:text-white">
                      Screenshot checked
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={async () => {
                      const ok = await confirm({
                        title: `Unapprove ${r.name}?`,
                        description: `${r.name} is removed from the player list and goes back for review. Changes made to the player since approval are lost.`,
                        confirmText: 'Unapprove',
                      });
                      if (ok) await run(r._id, () => unapprove({ registrationId: r._id }), `${r.name} moved back for review`);
                    }}
                    className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white"
                  >
                    Unapprove
                  </Button>
                </div>
              )}
              {r.status === 'rejected' && (
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run(r._id, () => unreject({ registrationId: r._id }), `${r.name} moved back for review`)} className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">
                  Unreject
                </Button>
              )}
            </li>
          ))}
          {rows && shown.length === 0 && (
            <li className="p-6 text-center text-sm text-slate-500">
              {rows.length === 0 ? 'No one has registered yet. Share the form link to get started.' : filter === 'paid' ? 'All caught up: nothing is waiting for review.' : 'Nothing here.'}
            </li>
          )}
          {rows === undefined && <li className="p-6 text-center text-sm text-slate-500">Loading…</li>}
        </ul>
      </main>

      {opened && (
        <RegistrationDetailsModal
          registration={opened}
          labels={labels}
          free={free}
          categoryName={categories.find((c) => c.id === opened.categoryId)?.name}
          onViewProof={setProofUrl}
          onClose={() => setOpenId(null)}
        />
      )}

      {proofUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setProofUrl(null)}>
          <div role="dialog" aria-modal="true" aria-label="Payment screenshot" className="relative max-h-[90dvh] w-full max-w-md overflow-hidden rounded-xl border border-slate-700 bg-slate-900 p-3" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setProofUrl(null)} aria-label="Close" className="absolute right-2 top-2 rounded-lg bg-black/50 p-1.5 text-slate-200 hover:text-white">
              <X className="w-4 h-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={proofUrl} alt="Payment screenshot" className="max-h-[80dvh] w-full rounded-lg object-contain" />
            <p className="mt-2 text-center text-xs text-slate-400">Check the amount and payee before you approve or confirm the payment.</p>
          </div>
        </div>
      )}

      {rejecting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setRejecting(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="reject-title" className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5" onClick={(e) => e.stopPropagation()}>
            <h2 id="reject-title" className="mb-3 text-lg font-bold">Reject {rejecting.name}?</h2>
            <label htmlFor="reject-reason" className="text-xs text-slate-400">Reason (kept on the registration)</label>
            <textarea id="reject-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} autoFocus className="mt-1 min-h-20 w-full rounded-md border border-slate-600 bg-slate-800 p-2 text-sm text-white" />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setRejecting(null)} className="border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white">Cancel</Button>
              <Button
                variant="destructive"
                disabled={!reason.trim() || busy !== null}
                onClick={() => run(rejecting.id, async () => { await reject({ registrationId: rejecting.id, reason }); setRejecting(null); }, `${rejecting.name} rejected`)}
              >
                Reject
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
