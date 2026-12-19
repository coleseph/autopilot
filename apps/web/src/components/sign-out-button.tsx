'use client';

import { Button } from '@autopilot/ui';
import { clearClientCaches } from '../lib/client-cache.js';

/** Clears client-side stores, then ends the session on the server (auth routes arrive with T-103). */
export function SignOutButton() {
  return (
    <Button
      variant="secondary"
      onClick={() => {
        void clearClientCaches({
          localStorage: window.localStorage,
          sessionStorage: window.sessionStorage,
          indexedDB: window.indexedDB,
          caches: window.caches,
        }).finally(() => {
          window.location.assign('/auth/logout');
        });
      }}
    >
      Sign out
    </Button>
  );
}
