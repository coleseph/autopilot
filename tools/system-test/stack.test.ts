import { describe, expect, it } from 'vitest';
import { systemSpecs } from './stack.js';

describe('systemSpecs (T-728)', () => {
  const specs = systemSpecs({
    databaseUrl: 'postgres://autopilot@127.0.0.1:54329/system',
    fixtureOrigin: 'http://127.0.0.1:4100',
    objectDir: '/tmp/system-objects',
  });
  const env = (name: string) => specs.find((s) => s.name === name)?.env ?? {};

  it('preloads the egress guard into every process', () => {
    for (const s of specs) expect(s.env.NODE_OPTIONS).toMatch(/--import .*egress-guard\.mjs$/);
  });

  it('gives the API and workers the fixture network and the shared object directory', () => {
    for (const name of ['api', 'general', 'privacy', 'gmail']) {
      expect(env(name).FIXTURE_NETWORK_ORIGIN).toBe('http://127.0.0.1:4100');
      expect(env(name).DEV_OBJECT_DIR).toBe('/tmp/system-objects');
      expect(env(name).ENV).toBe('test');
    }
    expect(env('general').RESUME_EXTRACT_LOCAL).toBe('1');
    expect(env('general').SCHEDULE_SCALE).toBe('600');
    expect(env('api').SCHEDULE_SCALE).toBeUndefined();
    expect(env('web').FIXTURE_NETWORK_ORIGIN).toBeUndefined();
  });

  it('connects each service with its own login when given one', () => {
    const s = systemSpecs({
      databaseUrl: 'postgres://super@127.0.0.1/y',
      logins: {
        api: 'postgres://app@127.0.0.1/y',
        general: 'postgres://worker@127.0.0.1/y',
        privacy: 'postgres://privacy@127.0.0.1/y',
        gmail: 'postgres://gmail@127.0.0.1/y',
      },
      fixtureOrigin: 'http://127.0.0.1:1',
      objectDir: '/tmp/o',
    });
    const url = (name: string) => s.find((x) => x.name === name)?.env.DATABASE_URL;
    expect(url('api')).toBe('postgres://app@127.0.0.1/y');
    expect(url('general')).toBe('postgres://worker@127.0.0.1/y');
    expect(url('privacy')).toBe('postgres://privacy@127.0.0.1/y');
    expect(url('gmail')).toBe('postgres://gmail@127.0.0.1/y');
  });

  it('turns the Gmail group on only in the API and gmail worker, with fixture-only values', () => {
    expect(env('api').GMAIL_PUSH_SUBSCRIPTION).toBe(
      'projects/fixture-project/subscriptions/gmail-push',
    );
    expect(env('gmail').GMAIL_PUSH_TOPIC).toBe('projects/fixture-project/topics/gmail-push');
    // CO-18: the general worker refuses the Gmail group; only the gmail role holds it.
    expect(env('general').GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
    expect(env('privacy').GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
    expect(env('web').GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
    // The client id is the fixture's own, never a real Google one.
    for (const name of ['api', 'gmail'])
      expect(env(name).GOOGLE_OAUTH_CLIENT_ID).toBe('fixture-client-id.apps.fixture.test');
  });

  it('T-950 adds a crawl worker: role crawl on its own port, the general login, started after general', () => {
    const crawl = specs.find((s) => s.name === 'crawl');
    expect(crawl?.env.WORKER_ROLE).toBe('crawl');
    expect(crawl?.env.HEALTH_PORT).toBe('8094');
    expect(crawl?.ready).toBe('http://127.0.0.1:8094/readyz');
    expect(crawl?.stage).toBe(2);
    expect(env('crawl').SCHEDULE_SCALE).toBe('600');
    expect(env('crawl').FIXTURE_NETWORK_ORIGIN).toBe(env('general').FIXTURE_NETWORK_ORIGIN);
    const withLogins = systemSpecs({
      databaseUrl: 'postgres://x@127.0.0.1/y',
      logins: { general: 'postgres://worker@127.0.0.1/y' },
      fixtureOrigin: 'http://127.0.0.1:4100',
      objectDir: '/tmp/objects',
    });
    expect(withLogins.find((s) => s.name === 'crawl')?.env.DATABASE_URL).toBe(
      'postgres://worker@127.0.0.1/y',
    );
  });

  it('adds a gmail worker (CO-18): role gmail on its own port, started after general', () => {
    const gmail = specs.find((s) => s.name === 'gmail');
    expect(gmail?.env.WORKER_ROLE).toBe('gmail');
    expect(gmail?.env.HEALTH_PORT).toBe('8093');
    expect(gmail?.ready).toBe('http://127.0.0.1:8093/readyz');
    expect(gmail?.stage).toBe(2);
    expect(env('gmail').LLM_MODE).toBe('scripted');
    expect(env('general').WORKER_ROLE).toBe('general');
  });

  it('can leave a process out', () => {
    const s = systemSpecs({
      databaseUrl: 'postgres://x@127.0.0.1/y',
      fixtureOrigin: 'http://127.0.0.1:1',
      objectDir: '/tmp/o',
      skip: ['web'],
    });
    expect(s.map((x) => x.name)).not.toContain('web');
  });

  it('T-810: a second API task runs the API with its login and settings on its own port', () => {
    const s = systemSpecs({
      databaseUrl: 'postgres://super@127.0.0.1/y',
      logins: { api: 'postgres://app@127.0.0.1/y' },
      fixtureOrigin: 'http://127.0.0.1:1',
      objectDir: '/tmp/o',
      secondApiPort: 8081,
      extraEnv: { api: { KV_URL: 'redis://127.0.0.1:6379/9' }, api2: { KV_URL: 'redis://x/8' } },
    });
    const api = s.find((x) => x.name === 'api');
    const api2 = s.find((x) => x.name === 'api2');
    expect(api2?.command).toEqual(api?.command);
    expect(api2?.ready).toBe('http://127.0.0.1:8081/readyz');
    expect(api2?.env.PORT).toBe('8081');
    expect(api?.env.PORT).toBe('8080');
    expect(api2?.env.DATABASE_URL).toBe('postgres://app@127.0.0.1/y');
    expect(api2?.env.GOOGLE_OAUTH_CLIENT_ID).toBe(api?.env.GOOGLE_OAUTH_CLIENT_ID);
    expect(api2?.env.AUTH_CONTEXT_KEY).toBe(api?.env.AUTH_CONTEXT_KEY);
    expect(api?.env.KV_URL).toBe('redis://127.0.0.1:6379/9');
    expect(api2?.env.KV_URL).toBe('redis://x/8');
    expect(
      systemSpecs({ databaseUrl: 'x', fixtureOrigin: 'y', objectDir: 'z' }).map((x) => x.name),
    ).not.toContain('api2');
  });
});
