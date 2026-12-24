import { Check } from 'lucide-react';
import { formatRupees } from '@/convex/bidRules';
import { cn } from '@/lib/utils';
import type { PaymentProgress } from '@/lib/registrationSteps';

/**
 * "Step 1 of 2: Your details → Pay ₹200", so a paid registration says up front
 * that payment comes after the form (see paymentProgress in lib/registrationSteps).
 */
export function RegistrationSteps({ current, done, fee }: PaymentProgress & { fee: number }) {
  const steps = ['Your details', `Pay ${formatRupees(fee)}`];
  return (
    <nav aria-label="Registration progress" className="rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
        {done ? 'All steps done' : `Step ${current} of ${steps.length}`}
      </p>
      <ol className="mt-2 flex items-center gap-2">
        {steps.map((name, i) => {
          const n = i + 1;
          const complete = done || n < current;
          const active = !done && n === current;
          return (
            <li key={name} aria-current={active ? 'step' : undefined} className={cn('flex min-w-0 items-center gap-2', n < steps.length && 'flex-1')}>
              <span
                aria-hidden="true"
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                  complete ? 'bg-green-500 text-white' : active ? 'bg-blue-600 text-white ring-4 ring-blue-600/25' : 'bg-slate-800 text-slate-400',
                )}
              >
                {complete ? <Check className="h-4 w-4" /> : n}
              </span>
              <span className={cn('text-sm font-medium leading-tight', active ? 'text-white' : complete ? 'text-slate-300' : 'text-slate-500')}>
                {name}{complete && <span className="sr-only"> (done)</span>}
              </span>
              {n < steps.length && <span aria-hidden="true" className={cn('h-px min-w-4 flex-1', complete ? 'bg-green-500/60' : 'bg-slate-700')} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
