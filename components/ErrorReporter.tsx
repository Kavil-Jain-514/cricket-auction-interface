'use client';

import { useEffect } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useMutation } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { createErrorReporter, reportablePage, setErrorSink } from '@/lib/errorReports';

/**
 * Sends a signed-in user's uncaught errors, unhandled promise rejections and
 * reportAppError calls to the live-ops panel (ops:reportClientError). Signed
 * out (the public viewers of a live auction), nothing is sent. Mounted once,
 * in app/providers.tsx.
 */
export function ErrorReporter() {
  const { isSignedIn } = useAuth();
  const reportClientError = useMutation(api.ops.reportClientError);

  useEffect(() => {
    if (!isSignedIn) return;
    const report = createErrorReporter((r) => reportClientError(r));
    const page = () => reportablePage(window.location.pathname);
    const onError = (event: ErrorEvent) => report('window.error', event.error ?? event.message, page());
    const onRejection = (event: PromiseRejectionEvent) => report('unhandledrejection', event.reason, page());
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    const unsetSink = setErrorSink((fn, error) => report(fn, error, page()));
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      unsetSink();
    };
  }, [isSignedIn, reportClientError]);

  return null;
}
