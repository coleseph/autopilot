'use client';

import { ErrorState } from '@autopilot/ui';
import { useEffect } from 'react';
import { reportClientError } from '../lib/report-client-error.js';
import '@autopilot/ui/styles.css';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError(error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <main id="main">
          <ErrorState onRetry={reset} reference={error.digest} />
        </main>
      </body>
    </html>
  );
}
