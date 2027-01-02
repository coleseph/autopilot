/**
 * T-958: count which live application forms carry a bot check, without sending anything.
 *
 * For each posting the census opens the page, reads one value-free snapshot, classifies it with the
 * same detectors the runner uses (T-954: `detectChallenges`, `challengeClassOf`) and closes it. It
 * keeps counts and check kinds only: never a URL, a company, a job or a field value, so the report
 * holds no candidate data. Nothing here types, uploads, clicks or submits: the only page it is given
 * is a `ReadOnlyPage` (browser.ts), whose whole surface is `open` and `close`.
 *
 * Politeness: robots.txt first (a refusal counts as skipped, the page is never opened), then one
 * request at a time per host with a minimum interval, and an honest crawler User-Agent.
 */
import { z } from 'zod';
import {
  challengeClassOf,
  detectChallenges,
  type ChallengeClass,
  type ChallengeKind,
} from '../../packages/ats-core/src/dom/challenges.js';
import type { DomSnapshot } from '../../packages/ats-core/src/dom/snapshot.js';
import { isBannedTermsHost } from '../../packages/contracts/src/submission-terms.js';
import { createLexicon } from '../../packages/intents/src/lexicon.js';
import { normalizeQuestion } from '../../packages/intents/src/normalize.js';
import { TAXONOMY } from '../../packages/intents/src/taxonomy/index.js';
import { readingRefuses } from './reading.js';

export const SYSTEMS = ['greenhouse', 'lever', 'ashby'] as const;
export type CensusSystem = (typeof SYSTEMS)[number];

export const DEFAULT_PER_SYSTEM = 200;
/** One request at a time per host, at least this far apart (the crawl budget's own order of size). */
export const DEFAULT_MIN_INTERVAL_MS = 5000;

/**
 * Which pages a system's census may open (CLAUDE.md: never LinkedIn, Indeed or Glassdoor, and a
 * count for one system must come from that system's own pages). Asked for the first page and again
 * for every navigation of the page itself, redirects included.
 */
export interface CensusPolicy {
  allows(system: CensusSystem, url: URL): boolean;
}

/**
 * The hosts that serve a system's public application forms, matched exactly (never by suffix).
 * Deliberately narrower than the terms register: `my.greenhouse.io`, `app.greenhouse.io` and the
 * other sign-in or account hosts of a system are not application forms, and a page that sends the
 * browser to one is a login wall, so the census does not follow it.
 */
export const FORM_HOSTS: Readonly<Record<CensusSystem, readonly string[]>> = Object.freeze({
  greenhouse: [
    'boards.greenhouse.io',
    'job-boards.greenhouse.io',
    'boards.eu.greenhouse.io',
    'job-boards.eu.greenhouse.io',
  ],
  lever: ['jobs.lever.co', 'jobs.eu.lever.co'],
  ashby: ['jobs.ashbyhq.com'],
});

/** The real rule: https, never a banned site, and exactly one of the system's form hosts. */
export const systemPolicy: CensusPolicy = {
  allows: (system, url) => {
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === 'https:' &&
      !isBannedTermsHost(host) &&
      readingRefuses(host) === null &&
      FORM_HOSTS[system].includes(host)
    );
  },
};

/** What the census may do to a page. There is deliberately nothing else: no type, upload or click. */
/** The hosts of each system's public posting data, the only addresses it may be asked for at. */
const DATA_HOSTS: Readonly<Record<CensusSystem, readonly string[]>> = Object.freeze({
  greenhouse: ['boards-api.greenhouse.io', 'boards-api.eu.greenhouse.io'],
  lever: [],
  ashby: [],
});

export const postingDataPolicy: CensusPolicy = {
  allows: (system, url) =>
    url.protocol === 'https:' &&
    readingRefuses(url.hostname) === null &&
    DATA_HOSTS[system].includes(url.hostname.toLowerCase()),
};

export interface ReadOnlyPage {
  /**
   * Loads the page with GET only and returns its snapshot, or null when it did not load. The page
   * may not leave the system's own domains (the policy is applied to every redirect hop).
   */
  open(url: string, system: CensusSystem): Promise<DomSnapshot | null>;
}

export interface CensusRobots {
  isAllowed(url: URL): Promise<boolean>;
}

export interface CensusLimiter {
  run<T>(host: string, fn: () => Promise<T>): Promise<T>;
}

// --- classifying one page ------------------------------------------------------------------------

export type CheckClass = 'none' | ChallengeClass;

export interface FormReading {
  readonly check: CheckClass;
  readonly kinds: readonly ChallengeKind[];
  /** A field that asks the person to certify the application is true (`accuracy_attestation`). */
  readonly accuracy: boolean;
  /** A field about AI use (`ai_use_attestation`). */
  readonly aiUse: boolean;
}

const lexicon = createLexicon(TAXONOMY);

/** Which of the two certifications a form asks for, from its field and group labels only. */
export function certificationsOf(snap: DomSnapshot): { accuracy: boolean; aiUse: boolean } {
  const out = { accuracy: false, aiUse: false };
  for (const c of snap.controls) {
    if (c.tag === 'input' && c.type !== 'checkbox' && c.type !== 'radio') continue;
    const hit = lexicon.match(normalizeQuestion(`${c.groupLabel} ${c.label}`));
    if (hit.kind !== 'hit') continue;
    if (hit.intent === 'accuracy_attestation') out.accuracy = true;
    if (hit.intent === 'ai_use_attestation') out.aiUse = true;
  }
  return out;
}

/** True when the page shows an application form at all (a closed job or an error page does not). */
export const hasForm = (snap: DomSnapshot): boolean =>
  snap.controls.some((c) => c.visible && (c.tag !== 'input' || c.type !== 'hidden'));

export function readForm(snap: DomSnapshot): FormReading {
  const challenges = detectChallenges(snap);
  return {
    check: challengeClassOf(challenges) ?? 'none',
    kinds: challenges.map((c) => c.kind),
    ...certificationsOf(snap),
  };
}

// --- the report ----------------------------------------------------------------------------------

const Count = z.int().min(0);
const KindCounts = z.record(z.string(), z.object({ passive: Count, interactive: Count }).strict());
const Share = z.number().min(0).max(1);

export const SystemReport = z
  .object({
    /** Postings picked for this system. */
    sampled: Count,
    /** The URL was not on this system's own domains (or not https, or a banned site): never opened. */
    refusedHost: Count,
    /** robots.txt did not allow the page, so it was never opened. */
    skippedRobots: Count,
    /** The page did not load or timed out. */
    failed: Count,
    /** The page loaded but showed no application form. */
    noForm: Count,
    /** Forms read: the base of every share below. */
    forms: Count,
    none: Count,
    passive: Count,
    interactive: Count,
    noneShare: Share,
    passiveShare: Share,
    interactiveShare: Share,
    /** Per check kind, how many forms carried it passive or interactive. */
    kinds: KindCounts,
    /** Forms with a field certifying the application is true and complete. */
    accuracyCertification: Count,
    /** Forms with a field about AI use. */
    aiUseCertification: Count,
    /** Forms with either. */
    anyCertification: Count,
  })
  .strict();
export type SystemReport = z.infer<typeof SystemReport>;

export const CensusReport = z
  .object({
    version: z.literal(1),
    generatedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    systems: z.record(z.enum(SYSTEMS), SystemReport),
  })
  .strict();
export type CensusReport = z.infer<typeof CensusReport>;

interface Tally {
  sampled: number;
  refusedHost: number;
  skippedRobots: number;
  failed: number;
  noForm: number;
  none: number;
  passive: number;
  interactive: number;
  kinds: Record<string, { passive: number; interactive: number }>;
  accuracy: number;
  aiUse: number;
  any: number;
}

const emptyTally = (): Tally => ({
  sampled: 0,
  refusedHost: 0,
  skippedRobots: 0,
  failed: 0,
  noForm: 0,
  none: 0,
  passive: 0,
  interactive: 0,
  kinds: {},
  accuracy: 0,
  aiUse: 0,
  any: 0,
});

function addReading(t: Tally, r: FormReading, snap: DomSnapshot): void {
  t[r.check] += 1;
  if (r.check !== 'none') {
    // One count per kind, at the worst class seen for it on this page.
    for (const c of detectChallenges(snap)) {
      const k = (t.kinds[c.kind] ??= { passive: 0, interactive: 0 });
      k[c.class] += 1;
    }
  }
  if (r.accuracy) t.accuracy += 1;
  if (r.aiUse) t.aiUse += 1;
  if (r.accuracy || r.aiUse) t.any += 1;
}

const share = (n: number, of: number): number =>
  of === 0 ? 0 : Math.round((n / of) * 1000) / 1000;

function toReport(t: Tally): SystemReport {
  const forms = t.none + t.passive + t.interactive;
  return {
    sampled: t.sampled,
    refusedHost: t.refusedHost,
    skippedRobots: t.skippedRobots,
    failed: t.failed,
    noForm: t.noForm,
    forms,
    none: t.none,
    passive: t.passive,
    interactive: t.interactive,
    noneShare: share(t.none, forms),
    passiveShare: share(t.passive, forms),
    interactiveShare: share(t.interactive, forms),
    kinds: t.kinds,
    accuracyCertification: t.accuracy,
    aiUseCertification: t.aiUse,
    anyCertification: t.any,
  };
}

// --- picking the sample --------------------------------------------------------------------------

/** A small seeded generator, so a sample can be reproduced from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The employer of a posting URL: its first path segment, else its host. */
export function employerOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split('/').find((s) => s !== '') ?? u.host;
  } catch {
    return url;
  }
}

/**
 * Up to `n` URLs spread over as many employers as possible: employers in a seeded random order, one
 * posting from each in turn, so no employer is drawn twice until every employer has been drawn once.
 */
export function sampleSpread(urls: readonly string[], n: number, seed: number): string[] {
  const rand = mulberry32(seed);
  const byEmployer = new Map<string, string[]>();
  for (const url of [...new Set(urls)]) {
    const e = employerOf(url);
    const list = byEmployer.get(e);
    if (list) list.push(url);
    else byEmployer.set(e, [url]);
  }
  const queues = shuffled([...byEmployer.keys()].sort(), rand).map((e) =>
    shuffled(byEmployer.get(e) ?? [], rand),
  );
  const out: string[] = [];
  for (let round = 0; out.length < n; round += 1) {
    let any = false;
    for (const q of queues) {
      const url = q[round];
      if (url === undefined) continue;
      any = true;
      out.push(url);
      if (out.length >= n) break;
    }
    if (!any) break;
  }
  return out;
}

// --- running it ----------------------------------------------------------------------------------

export interface CensusDeps {
  readonly page: ReadOnlyPage;
  /** Required, so a caller has to choose; production uses `systemPolicy`. */
  readonly policy: CensusPolicy;
  readonly robots: CensusRobots;
  readonly limiter: CensusLimiter;
  /** YYYY-MM-DD. */
  readonly today: string;
  /** Called once per posting with the system and the outcome only, for the operator's progress line. */
  readonly progress?: (system: CensusSystem, outcome: string) => void;
}

async function readOne(
  system: CensusSystem,
  raw: string,
  t: Tally,
  deps: CensusDeps,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    t.failed += 1;
    return 'failed';
  }
  // Before robots.txt, before any request: a URL off the system's own domains is never contacted.
  // The reading note comes before the caller's policy, so no policy can allow what a note refuses.
  if (readingRefuses(url.hostname) !== null || !deps.policy.allows(system, url)) {
    t.refusedHost += 1;
    return 'refused_host';
  }
  if (!(await deps.robots.isAllowed(url))) {
    t.skippedRobots += 1;
    return 'skipped_robots';
  }
  const snap = await deps.limiter.run(url.host, () =>
    deps.page.open(url.href, system).catch(() => null),
  );
  if (snap === null) {
    t.failed += 1;
    return 'failed';
  }
  if (!hasForm(snap)) {
    t.noForm += 1;
    return 'no_form';
  }
  const reading = readForm(snap);
  addReading(t, reading, snap);
  return reading.check;
}

/** Runs the census over the given postings per system and returns the report. */
export async function runCensus(
  postings: Readonly<Record<CensusSystem, readonly string[]>>,
  deps: CensusDeps,
): Promise<CensusReport> {
  const systems: Partial<Record<CensusSystem, SystemReport>> = {};
  for (const system of SYSTEMS) {
    const t = emptyTally();
    for (const raw of postings[system]) {
      t.sampled += 1;
      // The read must not depend on whether anyone listens: `?.(…)` skips its arguments when absent.
      const outcome = await readOne(system, raw, t, deps);
      deps.progress?.(system, outcome);
    }
    systems[system] = toReport(t);
  }
  return CensusReport.parse({ version: 1, generatedOn: deps.today, systems });
}
