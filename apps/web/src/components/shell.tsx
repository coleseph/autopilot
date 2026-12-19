import { SkipLink } from '@autopilot/ui';
import type { ReactNode } from 'react';
import type { Session } from '../lib/session.js';
import { MainNav } from './nav.js';
import { SignOutButton } from './sign-out-button.js';

export function Shell({ session, children }: { session: Session; children: ReactNode }) {
  return (
    <>
      <SkipLink href="#main">Skip to main content</SkipLink>
      <div className="ap-shell">
        <aside className="ap-shell__nav">
          <p className="ap-shell__brand">Autopilot</p>
          <MainNav />
          <p>
            <span className="ap-visually-hidden">Signed in as </span>
            {session.displayName}
          </p>
          <SignOutButton />
        </aside>
        <main id="main" className="ap-shell__main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </>
  );
}
