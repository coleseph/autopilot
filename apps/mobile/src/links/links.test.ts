import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_LINK_EXCLUDES, APP_LINK_PATHS } from '@autopilot/app-client/app-links';
import { MOBILE_SCREENS } from '@autopilot/contracts';
import { ROUTE_TABLE } from '../shell/routes';
import { LINK_TABLE, resolveLink, resolvePath, routeFor } from './table';
import { holdRoute, takeRoute } from './pending';

const ID = '018f0001-0000-7000-8000-000000000001';
const ORIGIN = 'https://app.example.com';

/** Routes the shell opens: its table plus the application detail pattern. */
function isKnownRoute(route: string): boolean {
  if (ROUTE_TABLE.includes(route)) return true;
  const m = /^\/applications\/([^/]+)$/u.exec(route);
  return m !== null && MOBILE_SCREENS.includes('applications/[applicationId]');
}

/** Pages with no phone screen (web-only parity rows): the phone opens them in the browser. */
const WEB_ONLY_LINKS: readonly string[] = ['/events/'];

function kindLinks(): string[] {
  const file = path.resolve(__dirname, '../../../workers/src/notify/kinds.ts');
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/^\s*link: [`'](\/[^`']*)[`'],/gmu)]
    .map((m) => (m[1] ?? '').replace('${applicationId}', ID))
    .filter((link) => !WEB_ONLY_LINKS.some((p) => link.startsWith(p)));
}

describe('links from email and the web (T-915)', () => {
  it('T-915 AC 1: every path in the notification kinds resolves to a screen', () => {
    const links = kindLinks();
    expect(links.length).toBeGreaterThanOrEqual(8);
    for (const link of links) {
      const r = resolvePath(link);
      expect(r.kind).toBe('screen');
    }
    expect(resolvePath(`/applications/${ID}`)).toEqual({
      kind: 'screen',
      route: `/applications/${ID}`,
    });
  });

  it('T-915 AC 1: every row of the table names a route the shell opens', () => {
    for (const row of LINK_TABLE) {
      expect(isKnownRoute(row.app.replace(':id', ID))).toBe(true);
    }
  });

  it('T-915 AC 1: review, interview prep and the root open the matching screens', () => {
    expect(resolvePath(`/review/${ID}`)).toEqual({ kind: 'screen', route: `/applications/${ID}` });
    expect(resolvePath(`/interviews/${ID}/prep`)).toEqual({
      kind: 'screen',
      route: '/interviews',
    });
    expect(resolvePath('/')).toEqual({ kind: 'screen', route: '/today' });
    expect(resolvePath('/settings/security')).toEqual({ kind: 'screen', route: '/more/settings' });
  });

  it('T-915 AC 2: a crafted link opens a screen or Today and carries nothing else', () => {
    const crafted = [
      `/applications/${ID}?action=approve&confirm=1`,
      `/applications/${ID}#delete`,
      '/applications/../settings',
      `/applications/${ID}/approve`,
      '/applications/not-a-uuid',
      `/applications/${ID}%2Fapprove`,
      '//evil.example/today',
      'javascript:alert(1)',
      'autopilot://applications/x',
      `https://evil.example/applications/${ID}`,
      `https://user:pw@app.example.com/applications/${ID}`,
      '',
    ];
    for (const link of crafted) {
      const route = routeFor(link, ORIGIN);
      expect(route === '/today' || route === `/applications/${ID}`).toBe(true);
      expect(route).not.toContain('?');
      expect(route).not.toContain('#');
    }
    expect(routeFor(`/applications/${ID}?action=approve`, ORIGIN)).toBe(`/applications/${ID}`);
    expect(routeFor('/applications/not-a-uuid', ORIGIN)).toBe('/today');
    expect(routeFor(`https://evil.example/applications/${ID}`, ORIGIN)).toBe('/today');
  });

  it('T-915 AC 2: ids are checked as UUIDs and every row only opens a screen', () => {
    expect(resolvePath('/applications/12345').kind).toBe('unknown');
    expect(resolvePath(`/applications/${ID.toUpperCase()}`)).toEqual({
      kind: 'screen',
      route: `/applications/${ID}`,
    });
    for (const row of LINK_TABLE) {
      expect(row.app).toMatch(/^\/[a-z/:]*$/u);
    }
  });

  it('T-915 AC 2: unsubscribe, opt-out and hand-off links stay in the browser', () => {
    for (const p of [
      '/u/' + 'A'.repeat(43) + '/one-click?k=digest',
      '/optout',
      '/m/pair',
      '/login',
    ]) {
      expect(resolvePath(p).kind).toBe('browser');
      expect(routeFor(p, ORIGIN)).toBe('/today');
    }
    expect(resolveLink(`${ORIGIN}/optout?t=x`, ORIGIN).kind).toBe('browser');
  });

  it('T-915 AC 3: a full link from a cold start resolves like its path', () => {
    expect(resolveLink(`${ORIGIN}/review/${ID}`, ORIGIN)).toEqual({
      kind: 'screen',
      route: `/applications/${ID}`,
    });
  });

  it('T-915 AC 3: a link tapped while signed out is held once and returns after sign-in', () => {
    holdRoute(routeFor(`/applications/${ID}`, ORIGIN));
    expect(takeRoute()).toBe(`/applications/${ID}`);
    expect(takeRoute()).toBeNull();
  });

  /** An id segment for each `*` in a claimed path. */
  const concrete = (p: string): string => p.replaceAll('*', ID);

  it('T-915 AC 3: every path the OS hands to the app is in the table, and every table path is claimed', () => {
    for (const p of APP_LINK_PATHS) expect(resolvePath(concrete(p)).kind).toBe('screen');
    const claimed = new Set(APP_LINK_PATHS.map(concrete));
    // The root is the public site and stays with the browser.
    const unclaimed = LINK_TABLE.map((r) => r.web.replaceAll(':id', ID)).filter(
      (w) => !claimed.has(w),
    );
    expect(unclaimed).toEqual(['/']);
  });

  it('T-915 AC 3: nothing that must stay in the browser is claimed', () => {
    for (const p of APP_LINK_PATHS) {
      expect(resolvePath(concrete(p)).kind).not.toBe('browser');
      for (const ex of APP_LINK_EXCLUDES) {
        const prefix = ex.replace(/\*$/u, '');
        expect(concrete(p).startsWith(prefix)).toBe(false);
      }
    }
  });
});
