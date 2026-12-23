import { AccountMenu, ShellFrame, ToastRegion } from '@autopilot/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { RouterNavDrawer } from './nav-drawer.js';
import { MainNav } from './nav.js';
import { SignOutButton } from './sign-out-button.js';

export interface ShellAccount {
  readonly label: string;
  readonly secondary?: string;
}

/**
 * Who is signed in. The real display name and email arrive with T-720 (`GET /v1/auth/me` account
 * fields, design T-719 section 5.3); until then the shell shows a neutral label.
 */
const FIXTURE_ACCOUNT: ShellAccount = { label: 'Your account' };

function AccountActions() {
  return (
    <>
      <Link className="ap-link-target" href="/settings">
        Settings
      </Link>
      <SignOutButton />
    </>
  );
}

export function Shell({
  account = FIXTURE_ACCOUNT,
  children,
}: {
  readonly account?: ShellAccount;
  readonly children: ReactNode;
}) {
  return (
    <ToastRegion>
      <ShellFrame
        sidebar={
          <>
            <p className="ap-shell__brand">Autopilot</p>
            <MainNav />
            <AccountMenu label={account.label} secondary={account.secondary} placement="up">
              <AccountActions />
            </AccountMenu>
          </>
        }
        topbar={
          <>
            <RouterNavDrawer>
              <MainNav />
              <AccountActions />
            </RouterNavDrawer>
            <span className="ap-shell__brand">Autopilot</span>
            <AccountMenu label={account.label} secondary={account.secondary}>
              <AccountActions />
            </AccountMenu>
          </>
        }
      >
        {children}
      </ShellFrame>
    </ToastRegion>
  );
}
