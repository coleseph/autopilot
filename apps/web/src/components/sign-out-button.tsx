'use client';

import { Button } from '@autopilot/ui';
import { clearClientCaches } from '../lib/client-cache.js';

/** Clears client-side stores, then ends the session through the API (POST /auth/logout). */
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
        })
          .then(() => fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }))
          .finally(() => {
            window.location.assign('/login');
          });
      }}
    >
      Sign out
    </Button>
  );
}
