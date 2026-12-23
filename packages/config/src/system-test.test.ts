import { describe, expect, it } from 'vitest';
import {
  EgressRefusedError,
  FixtureNetworkOrigin,
  fixtureNetworkFetch,
  looksDeployed,
  ScheduleScale,
  SYSTEM_TEST_KEYS,
  systemTestIssues,
  withSystemTestRefusal,
  ConfigError,
} from './index.js';

describe('system-test settings (T-728)', () => {
  it.each(SYSTEM_TEST_KEYS)('%s is refused in staging and prod', (key) => {
    for (const env of ['staging', 'prod'] as const)
      expect(systemTestIssues(env, { [key]: '1' })).toEqual([
        { path: key, message: 'is dev and test only' },
      ]);
  });

  it.each([
    ['NODE_ENV', 'production'],
    ['ECS_CONTAINER_METADATA_URI', 'http://169.254.170.2/v3/x'],
    ['ECS_CONTAINER_METADATA_URI_V4', 'http://169.254.170.2/v4/x'],
    ['AWS_EXECUTION_ENV', 'AWS_ECS_FARGATE'],
  ])('every setting is refused in dev when %s marks a deployed process', (marker, value) => {
    const env = Object.fromEntries([
      ...SYSTEM_TEST_KEYS.map((k) => [k, '1'] as const),
      [marker, value],
    ]);
    expect(looksDeployed(env)).toBe(true);
    expect(systemTestIssues('dev', env).map((i) => i.path)).toEqual([...SYSTEM_TEST_KEYS]);
    expect(systemTestIssues('dev', env)[0]?.message).toBe('is refused in a deployed process');
  });

  it('passes in dev and test on a developer machine, and when unset anywhere', () => {
    const env = Object.fromEntries(SYSTEM_TEST_KEYS.map((k) => [k, '1']));
    expect(systemTestIssues('dev', { ...env, NODE_ENV: 'development' })).toEqual([]);
    expect(systemTestIssues('test', env)).toEqual([]);
    expect(systemTestIssues('prod', { DEV_OBJECT_DIR: '' })).toEqual([]);
  });

  describe('LLM_MODE=scripted (D12 amendment)', () => {
    const origin = 'http://127.0.0.1:4100';

    it('is refused in staging and prod', () => {
      for (const env of ['staging', 'prod'] as const)
        expect(
          systemTestIssues(env, { LLM_MODE: 'scripted', FIXTURE_NETWORK_ORIGIN: origin }),
        ).toContainEqual({ path: 'LLM_MODE', message: 'scripted is dev and test only' });
    });

    it('is refused in a process that looks deployed', () => {
      const env = {
        LLM_MODE: 'scripted',
        FIXTURE_NETWORK_ORIGIN: origin,
        AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
      };
      expect(systemTestIssues('test', env)).toContainEqual({
        path: 'LLM_MODE',
        message: 'scripted is refused in a deployed process',
      });
    });

    it('is refused without a literal loopback fixture origin', () => {
      for (const o of [undefined, 'http://localhost:4100', 'https://api.example.com'])
        expect(
          systemTestIssues('test', {
            LLM_MODE: 'scripted',
            ...(o === undefined ? {} : { FIXTURE_NETWORK_ORIGIN: o }),
          }),
          String(o),
        ).toContainEqual({
          path: 'LLM_MODE',
          message: 'scripted needs FIXTURE_NETWORK_ORIGIN set to a literal loopback origin',
        });
    });

    it('passes in dev and test with a loopback origin, and other modes are not touched', () => {
      expect(
        systemTestIssues('test', { LLM_MODE: 'scripted', FIXTURE_NETWORK_ORIGIN: origin }),
      ).toEqual([]);
      expect(systemTestIssues('prod', { LLM_MODE: 'live' })).toEqual([]);
    });
  });

  it('accepts only a literal loopback http origin', () => {
    expect(FixtureNetworkOrigin.parse('http://127.0.0.1:4100')).toBe('http://127.0.0.1:4100');
    expect(FixtureNetworkOrigin.parse('http://[::1]:4100')).toBe('http://[::1]:4100');
    for (const bad of [
      'http://localhost:4100',
      'https://127.0.0.1:4100',
      'http://127.0.0.2:4100',
      'http://127.0.0.1:4100/',
      'http://127.0.0.1:4100/x',
      'http://127.0.0.1',
      'http://127.0.0.1:99999',
      'http://user@127.0.0.1:4100',
      'http://127.0.0.1.example.com:4100',
    ])
      expect(FixtureNetworkOrigin.safeParse(bad).success, bad).toBe(false);
  });

  it('bounds the schedule scale', () => {
    expect(ScheduleScale.parse('600')).toBe(600);
    for (const bad of ['0', '-1', '3601', '1.5', 'x'])
      expect(ScheduleScale.safeParse(bad).success, bad).toBe(false);
  });
});

describe('fixtureNetworkFetch (T-728 D2)', () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const base = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(new Response('ok'));
  };
  const f = fixtureNetworkFetch('http://127.0.0.1:4100', base);

  it('rewrites a listed host to the fixture server, keeping path and query', async () => {
    calls.length = 0;
    await f('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true', {
      headers: { authorization: 'Bearer x', accept: 'application/json' },
    });
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:4100/boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
    );
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('accept')).toBe('application/json');
    expect(calls[0]?.init?.redirect).toBe('manual');
  });

  it('keeps the bearer token only for the fake Gmail API', async () => {
    calls.length = 0;
    await f('https://gmail.googleapis.com/gmail/v1/users/me/messages', {
      headers: { authorization: 'Bearer t' },
    });
    expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe('Bearer t');
  });

  it('passes loopback through and refuses every other host', async () => {
    calls.length = 0;
    await f('http://127.0.0.1:8080/readyz');
    expect(calls[0]?.url).toBe('http://127.0.0.1:8080/readyz');
    for (const url of [
      'https://example.com/',
      'https://evil.boards-api.greenhouse.io/x',
      'https://boards-api.greenhouse.io.evil.com/x',
      'http://boards-api.greenhouse.io/x',
      'https://boards-api.greenhouse.io:8443/x',
      'http://localhost:8080/',
      'https://api.workos.com/user_management',
    ])
      await expect(f(url), url).rejects.toBeInstanceOf(EgressRefusedError);
    expect(calls).toHaveLength(1);
  });

  it('refuses a non-loopback fixture origin at construction', () => {
    expect(() => fixtureNetworkFetch('http://10.0.0.1:4100', base)).toThrow();
    expect(() => fixtureNetworkFetch('http://localhost:4100', base)).toThrow();
  });
});

describe('withSystemTestRefusal', () => {
  const fail = () => {
    throw new ConfigError([{ path: 'DATABASE_URL', message: 'is required' }]);
  };
  it('reports leaks together with the parse errors, and alone when the parse passes', () => {
    const env = { ENV: 'staging', SCHEDULE_SCALE: '600' };
    expect(() => withSystemTestRefusal(env, fail)).toThrow(ConfigError);
    try {
      withSystemTestRefusal(env, fail);
    } catch (err) {
      expect((err as ConfigError).issues.map((i) => i.path)).toEqual([
        'SCHEDULE_SCALE',
        'DATABASE_URL',
      ]);
    }
    expect(() => withSystemTestRefusal(env, () => 1)).toThrow(ConfigError);
    expect(withSystemTestRefusal({ SCHEDULE_SCALE: '600' }, () => 1)).toBe(1);
    expect(() =>
      withSystemTestRefusal({ ENV: '', SCHEDULE_SCALE: '1', NODE_ENV: 'production' }, () => 1),
    ).toThrow(ConfigError);
  });
});
