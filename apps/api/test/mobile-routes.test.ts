import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { routes, withMobile, type AuthPolicy } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

/**
 * T-906: the API routes open to the phone are exactly the ones the parity file says the app calls.
 * The list comes from docs/plan/mobile/tools/parity.py through gen_mobile.py, which writes
 * docs/plan/mobile/mobile-routes.json. Default deny stays: a route is open to the app only when its
 * own contract lists mobile, and every difference from the parity list is named below with a reason.
 */
const ROOT = join(__dirname, '../../..');
const PARITY_FILE = join(ROOT, 'docs/plan/mobile/mobile-routes.json');
const ITEMS_FILE = join(ROOT, 'docs/plan/mobile/items.json');
const parity = new Set(
  z
    .object({ generatedBy: z.string(), mobile: z.array(z.string()).min(1) })
    .parse(JSON.parse(readFileSync(PARITY_FILE, 'utf8'))).mobile,
);

/**
 * Parity routes that stay closed to the app until the item that makes them safe there lands. A
 * deferral expires with its item: once that item's app screen folder exists, this test fails until
 * the route is opened or the deferral is moved, so it cannot go stale silently.
 */
const DEFERRED: Readonly<Record<string, { item: string; why: string }>> = {
  // T-926: the phone never calls the web connect routes (their consent URL and callback need a web
  // session). It has its own three routes below (APP_ONLY), bound to its pairing and verifier.
  'inbox.gmail_connect_start': {
    item: 'T-926',
    why: 'the web routes stay web-only; the phone connects through the three *_mobile routes',
  },
  'inbox.gmail_connect_complete': {
    item: 'T-926',
    why: 'the web routes stay web-only; the phone connects through the three *_mobile routes',
  },
  'billing.checkout': { item: 'T-933', why: 'the storefront switch (purchase_links_off) gates it' },
  'billing.portal': { item: 'T-933', why: 'the storefront switch (purchase_links_off) gates it' },
};

/** Routes only the app calls, so web pages never use them and parity cannot list them. */
const APP_ONLY: Readonly<Record<string, string>> = {
  'auth.mobile_step_up_start': 'starts the system-browser step-up (T-901)',
  'auth.mobile_step_up': 'exchanges the step-up code for a grant (T-901)',
  'client.events': "the phone's crash and health events (T-936); the web has no such reporter",
  'inbox.gmail_connect_start_mobile':
    'the phone starts Gmail consent through the web hand-off (T-926)',
  'inbox.gmail_connect_complete_mobile':
    'the phone finishes Gmail consent with its pairing and verifier (T-926)',
  'inbox.gmail_connect_cancel_mobile': 'the phone drops an unfinished Gmail connect (T-926)',
  'notifications.registerNativePush': 'the phone registers its APNs or FCM token (T-934)',
  'notifications.removeNativePush':
    'the phone removes its push token when push is turned off (T-934)',
  'notifications.nativePushStatus':
    'the phone asks whether push is available and registered (T-934)',
};

interface Contract {
  readonly id: string;
  readonly stepUp?: boolean;
  readonly auth: { readonly kind: string; readonly audiences?: readonly string[] };
}
const contracts = Object.values(routes) as unknown as readonly Contract[];
const audiences = (c: Contract): readonly string[] => c.auth.audiences ?? [];
const openToApp = new Set(
  contracts.filter((c) => audiences(c).includes('mobile')).map((c) => c.id),
);

describe('mobile routes match the parity list (T-906 AC 1)', () => {
  it('every parity route allows mobile, except the named deferrals', () => {
    const missing = [...parity].filter((id) => !openToApp.has(id) && !(id in DEFERRED));
    expect(missing).toEqual([]);
  });

  it('every route that allows mobile is a parity route or a named app-only route', () => {
    const extra = [...openToApp].filter((id) => !parity.has(id) && !(id in APP_ONLY));
    expect(extra).toEqual([]);
  });

  it('the exception lists are closed: each deferral is a parity route still closed to the app, each app-only route is outside parity', () => {
    for (const id of Object.keys(DEFERRED)) {
      expect(parity.has(id), id).toBe(true);
      expect(openToApp.has(id), id).toBe(false);
    }
    for (const id of Object.keys(APP_ONLY)) {
      expect(parity.has(id), id).toBe(false);
      expect(openToApp.has(id), id).toBe(true);
    }
  });

  it('a parity route the app reaches is also open to web', () => {
    for (const c of contracts.filter((x) => parity.has(x.id) && openToApp.has(x.id)))
      expect(audiences(c), c.id).toContain('web');
  });
});

describe('the extension still cannot reach a step-up route (T-906 AC 4)', () => {
  it('no step-up route in the whole table lists the extension', () => {
    const reachable = contracts.filter((c) => c.stepUp && audiences(c).includes('extension'));
    expect(reachable.map((c) => c.id)).toEqual([]);
  });
});

/** The app screen folders an item builds, from the `apps/mobile/src/app/<path>/**` globs in its files. */
const screenFolders = (() => {
  const items = z
    .array(z.object({ id: z.string(), files: z.array(z.string()) }).loose())
    .parse(JSON.parse(readFileSync(ITEMS_FILE, 'utf8')));
  return (id: string): string[] =>
    (items.find((i) => i.id === id)?.files ?? [])
      .filter((f) => f.startsWith('apps/mobile/src/app/') && f.endsWith('/**'))
      .map((f) => f.slice(0, -'/**'.length));
})();

describe('T-906 deferrals expire with their item', () => {
  it.each(Object.entries(DEFERRED))(
    '%s stays deferred only until its item builds its screen',
    (id, d) => {
      const folders = screenFolders(d.item);
      expect(folders.length, `${d.item} names no app screen folder`).toBeGreaterThan(0);
      for (const folder of folders)
        expect(
          existsSync(join(ROOT, folder)),
          `${folder} exists: ${d.item} has started its screen, so open ${id} to mobile there`,
        ).toBe(false);
    },
  );
});

describe('withMobile (T-906 AC 3)', () => {
  it('only adds mobile beside web on a signed-in policy, and keeps the owner check as it was', () => {
    const owner: AuthPolicy = {
      kind: 'owner',
      audiences: ['web'],
      resource: 'profile',
      idParam: 'profileId',
    };
    expect(withMobile(owner)).toEqual({ ...owner, audiences: ['web', 'mobile'] });
    expect(withMobile({ kind: 'authenticated', audiences: ['web'] })).toEqual({
      kind: 'authenticated',
      audiences: ['web', 'mobile'],
    });
    expect(() => withMobile({ kind: 'public' })).toThrow();
    expect(() => withMobile({ kind: 'authenticated', audiences: ['extension'] })).toThrow();
    expect(() => withMobile({ kind: 'authenticated', audiences: ['web', 'mobile'] })).toThrow();
  });
});
