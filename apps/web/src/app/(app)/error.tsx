'use client';

import { ErrorState } from '@autopilot/ui';
import { useEffect } from 'react';
import { reportClientError } from '../../lib/report-client-error.js';

/** Shows a plain-language message and the error digest; the exception text is never rendered. */
export default function ErrorBoundary({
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
