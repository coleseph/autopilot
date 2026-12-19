'use client';

import { ErrorState } from '@autopilot/ui';
import '@autopilot/ui/styles.css';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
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
