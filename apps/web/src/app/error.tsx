'use client';

import { ErrorState } from '@autopilot/ui';
import { useEffect } from 'react';
import { reportClientError } from '../lib/report-client-error.js';

/**
 * Catches what the signed-in layout throws, a session lookup that was rate limited or could not be
 * answered (T-801), so the person sees a retry state inside the app's styles, not a sign-in page.
 * The exception text is never rendered.
 */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError(error);
  }, [error]);
  return <ErrorState onRetry={reset} reference={error.digest} />;
}
