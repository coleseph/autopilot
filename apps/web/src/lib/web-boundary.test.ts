/**
 * T-733 / ADR-0029 point 6: apps/web renders and forwards. Every data change is an API route in
 * packages/contracts, so a native client later needs no business logic of its own. These checks
 * keep web a thin client; each one also runs on a planted violation to prove it can fail.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WEB_SRC = fileURLToPath(new URL('..', import.meta.url));
const APP_CLIENT_SRC = fileURLToPath(
  new URL('../../../../packages/app-client/src', import.meta.url),
);

/** Runtime dependencies web may have. A store, model, cloud, crypto or ATS package never goes here. */
export const ALLOWED_DEPENDENCIES: ReadonlySet<string> = new Set([
  // The shared calls and view models (MD-04, T-904). It is held to point 6 itself: it calls only the
  // API through callRoute, and has no fetch of its own (checked below).
  '@autopilot/app-client',
  '@autopilot/contracts',
  '@autopilot/core',
  '@autopilot/observability',
  '@autopilot/ui',
  'next',
  'react',
  'react-dom',
]);

/** Bare module specifiers web source may import (prefix match on the package name). */
export const ALLOWED_IMPORTS: readonly string[] = [
  '@autopilot/app-client',
  '@autopilot/contracts',
  '@autopilot/core',
  '@autopilot/observability/redact',
  // T-817: the logger, the instruments and the EMF start-up, without the database client.
  '@autopilot/observability/web',
  '@autopilot/ui',
  /** T-802: only `lib/client-assertion.ts` signs the visitor address with an HMAC (checked below). */
  'node:crypto',
  'next',
  'react',
  'react-dom',
];

/**
 * Names web may take from @autopilot/core: constants, types and pure display helpers. A new name
 * needs a reason here. A validator listed here is a pre-check only; the API repeats it.
 */
export const ALLOWED_CORE_NAMES: Readonly<Record<string, string>> = {
  SELF_ID_QUESTIONS: 'question text for the self-ID form',
  LANE_REASON_CODES: 'labels for lane reasons',
  ONBOARDING_STEPS: 'step order for the onboarding view',
  STEP_SPECS: 'step labels for the onboarding view',
  START_STEPS: 'the six first-run steps the onboarding page counts (T-853 D1)',
  stepSpec: 'looks up the label and why-line of one onboarding step (T-853)',
  startProgress: 'step N of 6 and minutes left, pure arithmetic over the view (T-853)',
  StartProgress: 'type',
  DECLINE: 'the decline option label',
  bucketOf: 'groups queue items for display',
  remindersFor: 'which event reminders are still ahead, for the register screen (T-837)',
  whenText: 'an event start in the person zone and the event zone (T-837)',
  compareScope:
    'picks grant or narrow for a send approval edit; the API repeats the comparison and refuses a mismatch (T-955)',
  reminderFor: 'display text for an interview reminder',
  stageOf: 'names the stage of an interview for its next-step line (T-847)',
  nextStepOf: 'the one next step shown for an interview stage (T-847)',
  INTERVIEW_KINDS: 'the twelve interview kinds, to list them in the kind picker (T-845)',
  KIND_PACKS: 'reviewed pack text per kind (labels, steps), shown as written (T-845)',
  ACCOMMODATION_NOTE: 'fixed note for a machine-scored step, shown as written (T-845)',
  NO_PROXY_NOTE: 'fixed note that nobody else may sit the step for the person (T-845)',
  ABOUT_WORK_QUESTION:
    'fixed question text the by-hand form shows when the screen is unsure (T-741 D11); the API repeats the screen',
  planFor: 'fits the reviewed pack to the days left, pure and deterministic (T-845)',
  InterviewKind: 'type',
  InterviewStage: 'type',
  StageFacts: 'type',
  showCount:
    'words a count with a comma and "10,000+", the same way as the sentences of the API (T-867)',
  validateTailoredResume:
    'form pre-check in the review edit view; the API re-runs provenance validation (ADR-0029, T-708)',
  QueueItemFacts: 'type',
  Reminder: 'type',
  QueueBucket: 'type',
  Claim: 'type',
  ProvenanceContext: 'type',
  ProvenanceIssue: 'type',
  ProvenanceIssueCode: 'type',
  TailoredResume: 'type',
  TailoredSection: 'type',
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|e2e)\./.test(name)) out.push(p);
  }
  return out;
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

export function dependencyViolations(pkg: {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}): string[] {
  const names = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
  ];
  return names.filter((n) => !ALLOWED_DEPENDENCIES.has(n));
}

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)['"]([^'"]+)['"]/g;

export function importViolations(text: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(text).matchAll(SPECIFIER)) {
    const spec = m[1] ?? '';
    if (spec.startsWith('.')) continue;
    const ok = ALLOWED_IMPORTS.some((a) => spec === a || spec.startsWith(`${a}/`));
    if (!ok) out.push(spec);
  }
  return out;
}

const CORE_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]@autopilot\/core['"]/g;

export function coreNameViolations(text: string): string[] {
  const out: string[] = [];
  const clean = stripComments(text);
  for (const m of clean.matchAll(CORE_IMPORT)) {
    for (const raw of (m[2] ?? '').split(',')) {
      const name = raw
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (name && !(name in ALLOWED_CORE_NAMES)) out.push(name);
    }
  }
  if (/import\s+\*\s+as\s+\w+\s+from\s*['"]@autopilot\/core['"]/.test(clean)) out.push('*');
  if (/import\s+\w+\s+from\s*['"]@autopilot\/core['"]/.test(clean)) out.push('default');
  return out;
}

/**
 * Every fetch must go to the API origin (a template that starts with an origin variable, such as
 * `${origin}/v1/...` or `${deps.apiOrigin}...`) or to a same-origin path ('/...'). Any other first
 * argument, such as an absolute URL or a bare variable, is a violation.
 */
/**
 * Fetches whose URL the API itself issued, by file. Each needs a reason. Nothing else may fetch a
 * URL held in a variable.
 */
export const ALLOWED_FETCH_ARGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'src/lib/practice-api.ts': {
    'up.uploadUrl': 'presigned upload URL returned by the files upload route (T-109)',
  },
  'src/lib/experience-api.ts': {
    'up.uploadUrl': 'presigned upload URL returned by the files upload route (T-109, T-721)',
  },
};

const FETCH_CALL = /\bfetch\)?\s*\(\s*([`'"])([^`'"]*)/g;
const API_ORIGIN = /^\$\{\s*(?:origin|apiOrigin|deps\.apiOrigin)\s*\}/;

export function fetchViolations(
  text: string,
  allowedArgs: Readonly<Record<string, string>> = {},
): string[] {
  const out: string[] = [];
  const clean = stripComments(text);
  for (const m of clean.matchAll(FETCH_CALL)) {
    const quote = m[1];
    const head = m[2] ?? '';
    const ok = (quote === '`' && API_ORIGIN.test(head)) || /^\/(?!\/)/.test(head);
    if (!ok) out.push(head.slice(0, 60));
  }
  const bare = /\bfetch\)?\s*\(\s*(?![`'"\s])([\w.]*)/g;
  for (const m of clean.matchAll(bare)) {
    const arg = m[1] ?? '';
    if (arg !== '' && arg in allowedArgs) continue;
    out.push(clean.slice(m.index, m.index + 40).split('\n')[0] ?? '');
  }
  return out;
}

/** Any call of a function named fetch, whatever the argument (T-904: the shared client has none). */
export function rawFetchCalls(text: string): string[] {
  return [...stripComments(text).matchAll(/\bfetch\)?\s*\(/g)].map((m) => m[0]);
}

describe('apps/web stays a thin client (ADR-0029)', () => {
  const files = sources(WEB_SRC);
  const read = (f: string) => readFileSync(f, 'utf8');
  const rel = (f: string) => relative(WEB_ROOT, f);

  it('T-733: scans the real web source', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('T-733: apps/web depends only on allowlisted packages', () => {
    const pkg = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as Parameters<
      typeof dependencyViolations
    >[0];
    expect(dependencyViolations(pkg)).toEqual([]);
  });

  it('T-733: web source imports only allowlisted modules', () => {
    const bad = files.flatMap((f) => importViolations(read(f)).map((s) => `${rel(f)}: ${s}`));
    expect(bad).toEqual([]);
  });

  it('T-802: only the client-assertion module (and tests) imports node:crypto', () => {
    const bad = files
      .filter((f) => !/\.test\.tsx?$/u.test(f) && rel(f) !== 'src/lib/client-assertion.ts')
      .filter((f) => /node:crypto/u.test(read(f)))
      .map(rel);
    expect(bad).toEqual([]);
  });

  it('T-733: web takes only allowlisted names from @autopilot/core', () => {
    const bad = files.flatMap((f) => coreNameViolations(read(f)).map((s) => `${rel(f)}: ${s}`));
    expect(bad).toEqual([]);
  });

  it('T-904: the shared client takes only allowlisted names from @autopilot/core', () => {
    const shared = sources(APP_CLIENT_SRC);
    expect(shared.length).toBeGreaterThan(5);
    const bad = shared.flatMap((f) => coreNameViolations(read(f)).map((s) => `${f}: ${s}`));
    expect(bad).toEqual([]);
  });

  it('T-904: the shared client has no fetch of its own (the fakes under testing/ and the type declarations aside)', () => {
    const shared = sources(APP_CLIENT_SRC).filter(
      (f) => !f.includes('/testing/') && !f.endsWith('.d.ts'),
    );
    const bad = shared.filter((f) => rawFetchCalls(read(f)).length > 0);
    expect(bad).toEqual([]);
  });

  it('T-733: every fetch goes to the API origin or a same-origin path', () => {
    const bad = files.flatMap((f) =>
      fetchViolations(read(f), ALLOWED_FETCH_ARGS[rel(f)]).map((s) => `${rel(f)}: ${s}`),
    );
    expect(bad).toEqual([]);
  });
});

describe('the guard fails on planted violations', () => {
  it('T-904: a fetch call, and an unlisted core name, in the shared client are refused', () => {
    expect(rawFetchCalls('const r = await fetch(url);')).toHaveLength(1);
    expect(rawFetchCalls('await (opts.fetch ?? fetch)(u);')).toHaveLength(1);
    expect(rawFetchCalls('// fetch(url) is not allowed\nconst x = 1;')).toHaveLength(0);
    expect(coreNameViolations("import { transition } from '@autopilot/core';")).toEqual([
      'transition',
    ]);
  });

  it('T-733: a database dependency is refused', () => {
    expect(
      dependencyViolations({ dependencies: { next: '1', '@autopilot/db': 'workspace:*' } }),
    ).toEqual(['@autopilot/db']);
    expect(dependencyViolations({ peerDependencies: { pg: '8' } })).toEqual(['pg']);
  });

  it('T-733: a server action that imports a store or SDK is refused', () => {
    const planted = [
      "'use server';",
      "import { withUserTx } from '@autopilot/db';",
      "import { Pool } from 'pg';",
      "const s3 = await import('@aws-sdk/client-s3');",
      "export * from '@autopilot/llm-gateway';",
      "import { callRoute } from '@autopilot/contracts';",
      "import { local } from './local.js';",
    ].join('\n');
    expect(importViolations(planted)).toEqual([
      '@autopilot/db',
      'pg',
      '@aws-sdk/client-s3',
      '@autopilot/llm-gateway',
    ]);
  });

  it('T-733: an unlisted core name, namespace import or default import is refused', () => {
    expect(
      coreNameViolations(
        "import { bucketOf, transition, type QueueBucket as B } from '@autopilot/core';",
      ),
    ).toEqual(['transition']);
    expect(coreNameViolations("import * as core from '@autopilot/core';")).toEqual(['*']);
    expect(coreNameViolations("import core from '@autopilot/core';")).toEqual(['default']);
  });

  it('T-733: a fetch to another origin or to a computed URL is refused', () => {
    const planted = [
      'await fetch(`${origin}/v1/auth/sign-out`, {});',
      'await (deps.fetch ?? fetch)(`${deps.apiOrigin}${route.path}`, {});',
      "await fetch('/auth/logout', {});",
      "await fetch('https://evil.example/collect', {});",
      "await fetch('//evil.example/x');",
      'await fetch(`https://${host}/x`);',
      'await fetch(url);',
      'await fetch(up.uploadUrl);',
    ].join('\n');
    expect(fetchViolations(planted, { 'up.uploadUrl': 'test' })).toEqual([
      'https://evil.example/collect',
      '//evil.example/x',
      'https://${host}/x',
      'fetch(url);',
    ]);
    expect(fetchViolations('await fetch(up.uploadUrl);')).toEqual(['fetch(up.uploadUrl);']);
  });
});
