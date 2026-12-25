/** T-939: promotion moves only the recorded build, one legal step at a time, and never uploads. */
import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ASC_API, ascToken, promoteIos } from './asc.ts';
import { type Fetch, PLAY_API } from './play.ts';
import { nextRelease, parseStep, promoteAndroid, STEPS } from './rollout.ts';

const PKG = 'com.autopilotjobs.app';
const SHA = 'ab'.repeat(32);
const VC = 1040203;

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

type Route = (method: string, path: string, body: unknown) => unknown;

/** A fake API: `route` answers each call (undefined = 404); every call is recorded. */
function fake(root: string, route: Route) {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method, url, body });
    const answer = route(method, url.slice(root.length), body);
    return Promise.resolve(
      new Response(JSON.stringify(answer ?? { error: 'unexpected' }), {
        status: answer === undefined ? 404 : 200,
      }),
    );
  };
  return { fetch, calls };
}

describe('Play rollout steps (T-939, AC 2)', () => {
  const at = (status: 'inProgress' | 'halted' | 'completed', userFraction?: number) => ({
    versionCodes: ['7'],
    status,
    ...(userFraction === undefined ? {} : { userFraction }),
  });

  it('walks 1 %, 5 %, 20 %, 50 %, complete; halts and resumes at the same fraction', () => {
    expect(nextRelease('start', '7', undefined)).toEqual(at('inProgress', 0.01));
    expect(nextRelease('5', '7', at('inProgress', 0.01))).toEqual(at('inProgress', 0.05));
    expect(nextRelease('20', '7', at('inProgress', 0.05))).toEqual(at('inProgress', 0.2));
    expect(nextRelease('50', '7', at('inProgress', 0.2))).toEqual(at('inProgress', 0.5));
    expect(nextRelease('complete', '7', at('inProgress', 0.5))).toEqual(at('completed'));
    expect(nextRelease('halt', '7', at('inProgress', 0.2))).toEqual(at('halted', 0.2));
    expect(nextRelease('resume', '7', at('halted', 0.2))).toEqual(at('inProgress', 0.2));
  });

  it('never silently replaces another version that is still rolling out', () => {
    expect(() => nextRelease('start', '8', at('inProgress', 0.2))).toThrow(
      /version code 7 is still rolling out; complete or halt it first/u,
    );
    // A halted release is replaced by its fix (runbook: halt, then fix forward), as is a finished one.
    const fresh = { versionCodes: ['8'], status: 'inProgress', userFraction: 0.01 };
    expect(nextRelease('start', '8', at('halted', 0.2))).toEqual(fresh);
    expect(nextRelease('start', '8', at('completed'))).toEqual(fresh);
  });

  it('refuses steps that do not follow from the current state', () => {
    expect(() => nextRelease('start', '7', at('inProgress', 0.01))).toThrow(
      /already in production/u,
    );
    expect(() => nextRelease('5', '7', undefined)).toThrow(/run step start first/u);
    expect(() => nextRelease('5', '8', at('inProgress', 0.01))).toThrow(
      /not the production release/u,
    );
    expect(() => nextRelease('5', '7', at('inProgress', 0.2))).toThrow(/only grows/u);
    expect(() => nextRelease('complete', '7', at('halted', 0.2))).toThrow(/resume it/u);
    expect(() => nextRelease('resume', '7', at('inProgress', 0.2))).toThrow(/cannot resume/u);
    expect(() => nextRelease('halt', '7', at('completed'))).toThrow(/cannot halt/u);
    expect(() => parseStep('100')).toThrow(/unknown step/u);
    expect(STEPS.map(parseStep)).toEqual([...STEPS]);
  });

  const play = (stored: { versionCode: number; sha256: string }[], production: unknown[] = []) =>
    fake(PLAY_API, (method, path) => {
      if (method === 'POST' && path === `/${PKG}/edits`) return { id: 'e1' };
      if (method === 'GET' && path === `/${PKG}/edits/e1/bundles`) return { bundles: stored };
      if (method === 'GET' && path === `/${PKG}/edits/e1/tracks/production`)
        return { releases: production };
      if (method === 'PUT' && path === `/${PKG}/edits/e1/tracks/production`) return {};
      if (method === 'POST' && path === `/${PKG}/edits/e1:commit`) return {};
      return undefined;
    });
  const input = (fetch: Fetch, step = parseStep('start')) => ({
    fetch,
    token: 't',
    packageName: PKG,
    versionCode: VC,
    recordedSha256: SHA,
    step,
  });

  it('starts the rollout of the recorded bundle and never uploads', async () => {
    const p = play([{ versionCode: VC, sha256: SHA }]);
    await expect(promoteAndroid(input(p.fetch))).resolves.toEqual({
      versionCodes: [String(VC)],
      status: 'inProgress',
      userFraction: 0.01,
    });
    expect(p.calls.some((c) => c.url.includes('/upload/'))).toBe(false);
    expect(p.calls.at(-1)?.url).toMatch(/:commit$/u);
  });

  it('refuses, without committing, a bundle that is missing or differs from the release record', async () => {
    for (const stored of [[], [{ versionCode: VC, sha256: 'cd'.repeat(32) }]]) {
      const p = play(stored);
      await expect(promoteAndroid(input(p.fetch))).rejects.toThrow(/no bundle|release record/u);
      expect(p.calls.some((c) => c.method === 'PUT' || c.url.endsWith(':commit'))).toBe(false);
    }
  });
});

describe('App Store promotion (T-939, AC 2)', () => {
  const APP = '1234567890';

  it('signs an ES256 token Apple can check: audience, issuer, 15 minutes', () => {
    const { privateKey: p8, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const iss = '57246542-96fe-1a63-e053-0824d011072a';
    const token = ascToken('ABC123DEF4', iss, p8, 1_000);
    const [h, b, s] = token.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
      alg: 'ES256',
      kid: 'ABC123DEF4',
      typ: 'JWT',
    });
    expect(JSON.parse(Buffer.from(b, 'base64url').toString())).toEqual({
      iss,
      iat: 1_000,
      exp: 1_900,
      aud: 'appstoreconnect-v1',
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${b}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s, 'base64url'),
    );
    expect(ok).toBe(true);
    expect(() => ascToken('bad', iss, p8)).toThrow(/key id/u);
  });

  const asc = (builds: unknown[], phased: unknown = null) =>
    fake(ASC_API, (method, path) => {
      if (method === 'GET' && path.startsWith('/builds?')) return { data: builds };
      if (method === 'GET' && path.startsWith(`/apps/${APP}/appStoreVersions?`))
        return { data: [{ id: 'v1', attributes: {} }] };
      if (method === 'PATCH' && path === '/appStoreVersions/v1/relationships/build') return {};
      if (method === 'GET' && path === '/appStoreVersions/v1/appStoreVersionPhasedRelease')
        return { data: phased };
      if (method === 'POST' && path === '/appStoreVersionPhasedReleases')
        return { data: { id: 'p1' } };
      if (method === 'POST' && path === '/reviewSubmissions') return { data: { id: 's1' } };
      if (method === 'POST' && path === '/reviewSubmissionItems') return { data: { id: 'i1' } };
      if (method === 'PATCH' && path === '/reviewSubmissions/s1') return { data: { id: 's1' } };
      if (method === 'PATCH' && path === '/appStoreVersionPhasedReleases/p1')
        return { data: { id: 'p1' } };
      return undefined;
    });
  const input = (fetch: Fetch, step = parseStep('start')) => ({
    fetch,
    token: 't',
    appId: APP,
    version: '1.4.2',
    buildNumber: VC,
    step,
  });

  it('attaches the one processed build with the tag build number, turns on phased release and submits', async () => {
    const a = asc([{ id: 'b1', attributes: { processingState: 'VALID' } }]);
    await expect(promoteIos(input(a.fetch))).resolves.toMatch(/submitted 1\.4\.2/u);
    expect(a.calls[0]?.url).toContain(`filter[version]=${String(VC)}`);
    expect(a.calls[0]?.url).toContain('filter[preReleaseVersion.version]=1.4.2');
    const attach = a.calls.find((c) => c.url.endsWith('/relationships/build'));
    expect(attach?.body).toEqual({ data: { type: 'builds', id: 'b1' } });
    expect(a.calls.at(-1)?.body).toMatchObject({ data: { attributes: { submitted: true } } });
    expect(a.calls.some((c) => /upload/iu.test(c.url))).toBe(false);
  });

  it('refuses when the build is missing, ambiguous or not processed, before changing anything', async () => {
    for (const builds of [
      [],
      [
        { id: 'b1', attributes: { processingState: 'VALID' } },
        { id: 'b2', attributes: { processingState: 'VALID' } },
      ],
      [{ id: 'b1', attributes: { processingState: 'PROCESSING' } }],
    ]) {
      const a = asc(builds);
      await expect(promoteIos(input(a.fetch))).rejects.toThrow(/build/u);
      expect(a.calls.every((c) => c.method === 'GET')).toBe(true);
    }
  });

  it('halts, resumes and completes the phased release only from the state each step needs', async () => {
    const cases: [string, string, string | undefined][] = [
      ['halt', 'ACTIVE', 'PAUSED'],
      ['resume', 'PAUSED', 'ACTIVE'],
      ['complete', 'ACTIVE', 'COMPLETE'],
      ['halt', 'PAUSED', undefined],
      ['resume', 'ACTIVE', undefined],
    ];
    for (const [step, from, to] of cases) {
      const a = asc([], { id: 'p1', attributes: { phasedReleaseState: from } });
      const run = promoteIos(input(a.fetch, parseStep(step)));
      if (to === undefined) {
        await expect(run, `${step} from ${from}`).rejects.toThrow(/needs/u);
        expect(a.calls.every((c) => c.method === 'GET')).toBe(true);
      } else {
        await expect(run).resolves.toContain(to);
        expect(a.calls.at(-1)?.body).toMatchObject({
          data: { attributes: { phasedReleaseState: to } },
        });
      }
    }
    await expect(promoteIos(input(asc([]).fetch, parseStep('20')))).rejects.toThrow(
      /Android only/u,
    );
  });
});
