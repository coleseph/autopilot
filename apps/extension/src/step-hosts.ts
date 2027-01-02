/**
 * Where the extension may fill a step for a system where the person sends (T-754 D12, D13).
 *
 * No content script is registered for these hosts. The person grants a site's permission on a
 * press in the side panel, and each fill injects the system's step script by file. This table says
 * which pages those are and which permission to ask for. It is the outer ring only: the system's own
 * `tenantOf` (in its step script) and the server decide whether an address is a form of the pinned
 * tenant and job.
 *
 * Only systems whose step spec exists are built and offered (`STEP_SYSTEMS_BUILT`); until parts 5
 * and 6 there are none, so a production build asks for no new permission. Oracle Recruiting, Taleo
 * and iCIMS share their domains with employers' own HR systems, so the permission asked for is the
 * exact host of the job the person opened, never a wildcard (Security's change 3). The manifest
 * still lists their wide pattern as optional, or Chrome refuses a request for one host.
 */
import { PERSON_SENDS_SYSTEMS, type PersonSendsSystem } from '@autopilot/contracts';
import { isBlockedHost, LOOPBACK_HOSTS, type BuildTarget } from './hosts.js';

interface HostRule {
  /** Exact hosts. */
  readonly hosts?: readonly string[];
  /** A vendor domain matched at a label boundary; the bare domain itself is never a form host. */
  readonly suffix?: string;
  /** Ask for the page's own host, never the pattern. */
  readonly exactHost: boolean;
}

export const STEP_HOST_RULES: Readonly<Record<PersonSendsSystem, HostRule>> = {
  smartrecruiters: { hosts: ['jobs.smartrecruiters.com'], exactHost: false },
  // jobs.workable.com is Workable's own job board and is never filled.
  workable: { hosts: ['apply.workable.com'], exactHost: false },
  paylocity: { hosts: ['recruiting.paylocity.com'], exactHost: false },
  workday: { suffix: 'myworkdayjobs.com', exactHost: false },
  taleo: { suffix: 'taleo.net', exactHost: true },
  oracle_recruiting: { suffix: 'oraclecloud.com', exactHost: true },
  icims: { suffix: 'icims.com', exactHost: true },
};

/**
 * The systems with a step spec in packages/ats-adapters (`src/<system>/step.ts`), in build order.
 * Parts 5 and 6 add smartrecruiters and workable, each after its look step.
 */
export const STEP_SYSTEMS_BUILT: readonly PersonSendsSystem[] = [];

/**
 * Non-production builds also carry a step script for our own saved form on the loopback fixture
 * server (`packages/ats-adapters/src/step/fixtures`), under this first path part. It is not a copy
 * of any employer's page.
 */
export const FIXTURE_STEP = {
  script: 'fixture',
  system: 'smartrecruiters',
  root: 'step-fixture',
} as const satisfies { script: string; system: PersonSendsSystem; root: string };

export interface StepPlace {
  readonly system: PersonSendsSystem;
  /** The script file name under step/ and watch/; null for a system we do not fill yet. */
  readonly script: string | null;
  /** What the panel asks the browser for. */
  readonly origins: readonly string[];
}

function wide(rule: HostRule): string[] {
  if (rule.hosts !== undefined) return rule.hosts.map((h) => `https://${h}/*`);
  return rule.suffix === undefined ? [] : [`https://*.${rule.suffix}/*`];
}

function matches(rule: HostRule, host: string): boolean {
  if (rule.hosts?.includes(host) === true) return true;
  return rule.suffix !== undefined && host.endsWith(`.${rule.suffix}`);
}

/** The optional host patterns the manifest lists: only for systems that are built. */
export function optionalStepOrigins(built: readonly PersonSendsSystem[]): string[] {
  return built.flatMap((s) => wide(STEP_HOST_RULES[s]));
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function fixturePlace(u: URL, target: BuildTarget): StepPlace | null {
  if (target === 'prod' || u.protocol !== 'http:') return null;
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(u.hostname)) return null;
  if (u.pathname.split('/')[1] !== FIXTURE_STEP.root) return null;
  return {
    system: FIXTURE_STEP.system,
    script: FIXTURE_STEP.script,
    origins: [`http://${u.hostname}/*`],
  };
}

/**
 * The system of a page where the person sends, with the script and the permission for it, or null.
 * Userinfo, ports, http (outside the loopback fixture), blocked sites and look-alikes are null.
 */
export function stepPlaceOf(
  url: string,
  target: BuildTarget,
  built: readonly PersonSendsSystem[] = STEP_SYSTEMS_BUILT,
): StepPlace | null {
  const u = parse(url);
  if (u === null || u.username !== '' || u.password !== '') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/u, '');
  if (isBlockedHost(host)) return null;
  if (u.protocol !== 'https:') return fixturePlace(u, target);
  if (u.port !== '') return null;
  const system = PERSON_SENDS_SYSTEMS.find((s) => matches(STEP_HOST_RULES[s], host));
  if (system === undefined) return null;
  const rule = STEP_HOST_RULES[system];
  return {
    system,
    script: built.includes(system) ? system : null,
    origins: rule.exactHost ? [`https://${host}/*`] : wide(rule),
  };
}

/** The scripts a build ships: the built systems, and the fixture outside production. */
export function stepScriptsFor(
  target: BuildTarget,
  built: readonly PersonSendsSystem[] = STEP_SYSTEMS_BUILT,
): string[] {
  return [...built, ...(target === 'prod' ? [] : [FIXTURE_STEP.script])];
}
