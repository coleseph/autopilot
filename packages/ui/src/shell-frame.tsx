/** The server part of the shell frame (T-719 section 5): sidebar, top bar and main, no state. */
import type { ReactNode } from 'react';
import { SkipLink } from './components.js';

export function ShellFrame({
  sidebar,
  topbar,
  children,
}: {
  /** Shown from 48rem up. */
  readonly sidebar: ReactNode;
  /** Shown below 48rem. */
  readonly topbar: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <SkipLink href="#main">Skip to main content</SkipLink>
      <div className="ap-shell">
        <aside className="ap-shell__nav">{sidebar}</aside>
        <div className="ap-shell__body">
          <div className="ap-topbar">{topbar}</div>
          <main id="main" className="ap-shell__main" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </>
  );
}
