import { SkipLink } from '@autopilot/ui';
import type { ReactNode } from 'react';
import { MainNav } from './nav.js';
import { SignOutButton } from './sign-out-button.js';

export function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <SkipLink href="#main">Skip to main content</SkipLink>
      <div className="ap-shell">
        <aside className="ap-shell__nav">
          <p className="ap-shell__brand">Autopilot</p>
          <MainNav />
          <p>Signed in</p>
          <SignOutButton />
        </aside>
        <main id="main" className="ap-shell__main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </>
  );
}
