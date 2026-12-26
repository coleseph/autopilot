/**
 * T-816: the real-employer guard's decisions over a fixed corpus, as a reviewed golden file. Mutation
 * testing showed that removing any one blocked domain (LinkedIn, Indeed and Glassdoor included), a
 * fixture host, a browser scheme or a refusal's detail changed no test. Review
 * `__golden__/guard.txt` line by line when it changes. Regenerate with
 * `npx vitest run --project unit packages/ats-core/src/guard/guard.oracle.test.ts -u`.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  TEST_MARKERS,
  currentDeployment,
  resolveDeployment,
  type Deployment,
} from './deployment.js';
import {
  FIXTURE_HOSTS,
  REAL_EMPLOYER_DOMAINS,
  isFixtureHost,
  isKnownEmployerHost,
  matchesDomain,
} from './hosts.js';
import { consoleGuardLogger, type GuardLogger } from './log.js';
import { isAllowedBrowserTarget } from './route-guard.js';
import { createSubmitGate, type SubmitRequest } from './submit-gate.js';

const j = (v: unknown): string => JSON.stringify(v);

function hostsSection(): string[] {
  const out = ['# fixture hosts', j([...FIXTURE_HOSTS])];
  for (const t of [
    'http://127.0.0.1:4100/x',
    'http://localhost/x',
    'http://LOCALHOST./x',
    'http://[::1]:8080/x',
    'http://127.0.0.2/x',
    'http://localhost.example/x',
    'not a url',
  ])
    out.push(`${t} fixture=${String(isFixtureHost(t))}`);
  out.push(`URL object fixture=${String(isFixtureHost(new URL('http://127.0.0.1/')))}`);

  out.push(
    '',
    '# real employer domains (every entry, a subdomain, a look-alike)',
    j(REAL_EMPLOYER_DOMAINS),
  );
  for (const d of REAL_EMPLOYER_DOMAINS) {
    out.push(
      `${d}: bare=${String(isKnownEmployerHost(`https://${d}/`))} sub=${String(isKnownEmployerHost(`https://jobs.${d}./a`))} upper=${String(isKnownEmployerHost(`https://WWW.${d.toUpperCase()}/a`))} lookalike=${String(isKnownEmployerHost(`https://not${d}/a`))} suffix=${String(isKnownEmployerHost(`https://${d}.evil.example/a`))}`,
    );
  }
  out.push(`garbage employer=${String(isKnownEmployerHost('::'))}`);
  out.push(
    `URL object employer=${String(isKnownEmployerHost(new URL('https://boards.greenhouse.io/x')))}`,
  );
  for (const [h, d] of [
    ['a.b', 'a.b'],
    ['x.a.b', 'a.b'],
    ['xa.b', 'a.b'],
    ['a.b', 'x.a.b'],
  ] as const)
    out.push(`matchesDomain(${h}, ${d})=${String(matchesDomain(h, d))}`);
  return out;
}

function routeSection(): string[] {
  const out = ['', '# browser targets'];
  for (const t of [
    'http://127.0.0.1:4100/greenhouse',
    'https://localhost/a',
    'ws://127.0.0.1:9229/devtools',
    'wss://127.0.0.1/x',
    'ftp://127.0.0.1/x',
    'file:///etc/passwd',
    'data:text/html,hi',
    'blob:http://127.0.0.1/uuid',
    'about:blank',
    'https://boards.greenhouse.io/acme',
    'http://example.com/',
    'nonsense',
  ])
    out.push(`${t} allowed=${String(isAllowedBrowserTarget(t))}`);
  return out;
}

function deploymentSection(): string[] {
  const out = ['', '# deployment'];
  const cases: [string, string, Record<string, string>][] = [
    ['prod', 'prod', { AUTOPILOT_ENV: 'prod' }],
    ['prod spaced upper', 'prod', { AUTOPILOT_ENV: ' PROD ' }],
    ['staging', 'prod', { AUTOPILOT_ENV: 'staging' }],
    ['test', 'prod', { AUTOPILOT_ENV: 'test' }],
    ['unknown env', 'prod', { AUTOPILOT_ENV: 'qa' }],
    ['no env', 'prod', {}],
    ['dev build', 'dev', { AUTOPILOT_ENV: 'prod' }],
    ['CI marker', 'prod', { AUTOPILOT_ENV: 'prod', CI: 'true' }],
    ['CI marker upper', 'prod', { AUTOPILOT_ENV: 'prod', CI: ' TRUE ' }],
    ['CI false', 'prod', { AUTOPILOT_ENV: 'prod', CI: 'false' }],
    ['CI FALSE spaced', 'prod', { AUTOPILOT_ENV: 'prod', CI: ' FALSE ' }],
    ['CI 0', 'prod', { AUTOPILOT_ENV: 'prod', CI: '0' }],
    ['CI empty', 'prod', { AUTOPILOT_ENV: 'prod', CI: ' ' }],
    ['VITEST and CI', 'prod', { AUTOPILOT_ENV: 'prod', VITEST: '1', CI: '1' }],
  ];
  for (const [label, buildTarget, env] of cases)
    out.push(`${label}: ${j(resolveDeployment({ buildTarget, env }))}`);
  for (const m of TEST_MARKERS)
    out.push(
      `marker ${m}: ${j(resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod', [m]: 'yes' } }).reasons)}`,
    );
  out.push(`current with explicit env: ${j(currentDeployment({ AUTOPILOT_ENV: 'staging' }))}`);
  out.push(`current from this process is prod: ${String(currentDeployment().isProd)}`);
  return out;
}

async function gateSection(): Promise<string[]> {
  const out = ['', '# submit gate: decision and log line'];
  const PROD: Deployment = resolveDeployment({
    buildTarget: 'prod',
    env: { AUTOPILOT_ENV: 'prod' },
  });
  const DEV: Deployment = resolveDeployment({ buildTarget: 'dev', env: {} });
  const req = (targetUrl: string, challengePresent = false): SubmitRequest => ({
    applicationId: 'app-1',
    traceId: 'trace-1',
    targetUrl,
    challengePresent,
  });
  type Lane = 'auto' | 'one_tap' | 'manual' | 'throws' | 'throws-string';
  const cases: [
    string,
    Deployment,
    SubmitRequest,
    Lane,
    'on' | 'off' | 'throws' | 'throws-string',
  ][] = [
    ['prod greenhouse auto', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'auto', 'off'],
    ['prod lever auto', PROD, req('https://jobs.lever.co/a/b/apply'), 'auto', 'off'],
    ['prod ashby auto', PROD, req('https://jobs.ashbyhq.com/a/b'), 'auto', 'off'],
    ['prod workday', PROD, req('https://acme.wd5.myworkdayjobs.com/apply'), 'auto', 'off'],
    ['prod http', PROD, req('http://boards.greenhouse.io/a/jobs/1'), 'auto', 'off'],
    ['prod HTTPS upper', PROD, req('HTTPS://boards.greenhouse.io/a/jobs/1'), 'auto', 'off'],
    ['prod fixture', PROD, req('http://127.0.0.1:4100/x'), 'auto', 'off'],
    ['prod garbage', PROD, req('not a url'), 'auto', 'off'],
    ['prod challenge', PROD, req('https://boards.greenhouse.io/a/jobs/1', true), 'auto', 'off'],
    ['prod killed', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'auto', 'on'],
    ['prod kill unreadable', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'auto', 'throws'],
    [
      'prod kill unreadable non-error',
      PROD,
      req('https://boards.greenhouse.io/a/jobs/1'),
      'auto',
      'throws-string',
    ],
    ['prod one_tap', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'one_tap', 'off'],
    ['prod manual', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'manual', 'off'],
    ['prod lane throws', PROD, req('https://boards.greenhouse.io/a/jobs/1'), 'throws', 'off'],
    [
      'prod lane throws non-error',
      PROD,
      req('https://boards.greenhouse.io/a/jobs/1'),
      'throws-string',
      'off',
    ],
    ['dev fixture auto', DEV, req('http://127.0.0.1:4100/x'), 'auto', 'off'],
    ['dev real host', DEV, req('https://boards.greenhouse.io/a/jobs/1'), 'auto', 'off'],
    ['dev fixture challenge', DEV, req('http://127.0.0.1:4100/x', true), 'auto', 'off'],
  ];
  for (const [label, deployment, request, lane, kill] of cases) {
    const lines: string[] = [];
    const logger: GuardLogger = {
      warn: (event, fields) => lines.push(`warn ${event} ${j(fields)}`),
      info: (event, fields) => lines.push(`info ${event} ${j(fields)}`),
    };
    const gate = createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
      deployment,
      logger,
      laneRecheck: () =>
        lane === 'throws'
          ? Promise.reject(new Error('db down'))
          : lane === 'throws-string'
            ? Promise.reject('db down') // eslint-disable-line @typescript-eslint/prefer-promise-reject-errors
            : Promise.resolve({ lane, policyVersion: 'lp-1' }),
      autoKilled: () =>
        kill === 'throws'
          ? Promise.reject(new Error('flag store down'))
          : kill === 'throws-string'
            ? Promise.reject('flag store down') // eslint-disable-line @typescript-eslint/prefer-promise-reject-errors
            : Promise.resolve(kill === 'on'),
    });
    out.push(`${label}: ${j(await gate.check(request))}`, ...lines.map((l) => `    ${l}`));
  }
  return out;
}

function loggerSection(): string[] {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    consoleGuardLogger.warn('guard.test', { a: 1 });
    consoleGuardLogger.info('guard.test', { b: 2 });
    return ['', '# console logger', `warn ${j(warn.mock.calls)}`, `info ${j(info.mock.calls)}`];
  } finally {
    warn.mockRestore();
    info.mockRestore();
  }
}

describe('real-employer guard oracle (T-816)', () => {
  it('matches the reviewed golden file', async () => {
    const out = [
      ...hostsSection(),
      ...routeSection(),
      ...deploymentSection(),
      ...(await gateSection()),
      ...loggerSection(),
    ];
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('__golden__/guard.txt');
  });
});
