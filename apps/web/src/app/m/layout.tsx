import type { ReactNode } from 'react';

/**
 * The pages the phone app opens in the system browser (T-902). No app shell and no session guard:
 * each page decides for itself, and none shows the rest of the site. The proxy sends no-store and
 * no-referrer for everything under /m/.
 */
export default function HandoffLayout({ children }: { children: ReactNode }) {
  return (
    <main id="main" className="ap-shell__main">
      {children}
    </main>
  );
}
