'use client';

import { NavDrawer } from '@autopilot/ui';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

/** Binds the drawer to the router, so following a link closes it. */
export function RouterNavDrawer({ children }: { readonly children: ReactNode }) {
  return (
    <NavDrawer fallbackHref="/menu" pathname={usePathname()}>
      {children}
    </NavDrawer>
  );
}
