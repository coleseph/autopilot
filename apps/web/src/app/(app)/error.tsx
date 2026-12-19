'use client';

import { ErrorState } from '@autopilot/ui';

/** Shows a plain-language message and the error digest; the exception text is never rendered. */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorState onRetry={reset} reference={error.digest} />;
}
