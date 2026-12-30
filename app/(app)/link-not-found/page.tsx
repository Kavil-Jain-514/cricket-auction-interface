// app/(app)/link-not-found/page.tsx
// proxy.ts shows this for /register/<name>, /auction/<name>, /results/<name>
// or /tournament/<name> when no tournament has that name or id (a typo, or a
// deleted tournament). The address bar keeps the link that was opened.
import Link from 'next/link';

export default function LinkNotFoundPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-linear-to-br from-slate-950 via-slate-900 to-slate-950 px-4 text-white">
      <div role="alert" className="max-w-md space-y-4 text-center">
        <h1 className="text-2xl font-bold">We couldn&apos;t find this tournament</h1>
        <p className="text-slate-400">
          Check the link with the organiser. It may have a typo, or the tournament may have been removed.
        </p>
        <Link href="/" className="inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-5 font-semibold hover:bg-blue-500">
          Go to Bid11Pro
        </Link>
      </div>
    </main>
  );
}
