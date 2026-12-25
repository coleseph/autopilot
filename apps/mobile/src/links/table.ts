import { isApplicationId } from '@autopilot/app-client/applications';
import { ROUTE_TABLE } from '../shell/routes';

/**
 * The one table that maps a web path to a phone screen (T-915). A link only ever opens a screen:
 * every target is a route in the shell's route table, and nothing here can call an action.
 *
 * A row matches its segments exactly. A `:id` segment must be a UUID (the same check the detail
 * screen applies), so an id never reaches a route unchecked. Query strings and fragments are
 * dropped before matching and are never passed on.
 */
interface Row {
  /** Web path, `:id` for a UUID segment. */
  readonly web: string;
  /** Phone route, `:id` filled from the matched segment. */
  readonly app: string;
}

export const LINK_TABLE: readonly Row[] = [
  { web: '/', app: '/today' },
  { web: '/today', app: '/today' },
  { web: '/jobs', app: '/jobs' },
  { web: '/applications', app: '/applications' },
  { web: '/applications/:id', app: '/applications/:id' },
  // The review of an application lives on its detail screen on the phone (T-918, T-919).
  { web: '/review/:id', app: '/applications/:id' },
  { web: '/interviews', app: '/interviews' },
  { web: '/interviews/:id/prep', app: '/interviews' },
  { web: '/inbox', app: '/more/inbox' },
  { web: '/profiles', app: '/more/profiles' },
  { web: '/answers', app: '/more/answers' },
  { web: '/experience', app: '/more/experience' },
  { web: '/agents', app: '/more/agents' },
  { web: '/insights', app: '/more/insights' },
  // Every settings page opens Settings until the phone has its own page for it.
  { web: '/settings', app: '/more/settings' },
  { web: '/settings/privacy', app: '/more/settings' },
  { web: '/settings/security', app: '/more/settings' },
  { web: '/settings/billing', app: '/more/settings' },
  { web: '/settings/notifications', app: '/more/settings' },
];

/**
 * Paths that always stay in the browser: unsubscribe and opt-out links (their token is the
 * credential) and the hand-off pages. The app never opens them, even if the system offers them.
 */
const BROWSER_PREFIXES = ['/u/', '/optout', '/m/', '/auth', '/login'] as const;

export const HOME_ROUTE = '/today';

export type LinkResult =
  | { readonly kind: 'screen'; readonly route: string }
  | { readonly kind: 'browser' }
  | { readonly kind: 'unknown' };

function stripQuery(path: string): string {
  const cut = path.search(/[?#]/u);
  return cut === -1 ? path : path.slice(0, cut);
}

function fill(app: string, id: string | null): string {
  return id === null ? app : app.replace(':id', id);
}

function matchRow(row: Row, parts: readonly string[]): { id: string | null } | null {
  const want = row.web.split('/').slice(1);
  if (row.web === '/') return parts.length === 0 ? { id: null } : null;
  if (want.length !== parts.length) return null;
  let id: string | null = null;
  for (const [i, w] of want.entries()) {
    const got = parts[i] ?? '';
    if (w === ':id') {
      if (!isApplicationId(got)) return null;
      id = got.toLowerCase();
    } else if (w !== got) return null;
  }
  return { id };
}

/** Resolves a web path (no origin). Anything the table does not name is `unknown`. */
export function resolvePath(rawPath: string): LinkResult {
  const path = stripQuery(rawPath);
  if (!path.startsWith('/') || path.startsWith('//')) return { kind: 'unknown' };
  if (BROWSER_PREFIXES.some((p) => path === p.replace(/\/$/u, '') || path.startsWith(p)))
    return { kind: 'browser' };
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  const parts = trimmed === '/' ? [] : trimmed.split('/').slice(1);
  if (parts.includes('')) return { kind: 'unknown' };
  for (const row of LINK_TABLE) {
    const hit = matchRow(row, parts);
    if (hit !== null) return { kind: 'screen', route: fill(row.app, hit.id) };
  }
  return { kind: 'unknown' };
}

/**
 * An app-relative path is either a web path in the table or a phone route itself (what the router
 * and the e2e flows use); both only open a screen.
 */
function resolveRelative(link: string): LinkResult {
  const web = resolvePath(link);
  if (web.kind !== 'unknown') return web;
  const path = stripQuery(link);
  return ROUTE_TABLE.includes(path) ? { kind: 'screen', route: path } : web;
}

/** A link as the system hands it over: a full https URL or an app-relative path. */
export function resolveLink(link: string, webOrigin: string | null): LinkResult {
  if (link.startsWith('/')) return resolveRelative(link);
  if (webOrigin === null) return { kind: 'unknown' };
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return { kind: 'unknown' };
  }
  if (u.origin !== new URL(webOrigin).origin || u.username !== '' || u.password !== '')
    return { kind: 'unknown' };
  return resolvePath(u.pathname);
}

/** The route to open for any link: a screen, or Today. Never echoes the input. */
export function routeFor(link: string, webOrigin: string | null): string {
  const r = resolveLink(link, webOrigin);
  return r.kind === 'screen' ? r.route : HOME_ROUTE;
}
