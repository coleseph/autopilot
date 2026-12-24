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
    for (const name of ['api', 'general', 'privacy']) {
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
      },
      fixtureOrigin: 'http://127.0.0.1:1',
      objectDir: '/tmp/o',
    });
    const url = (name: string) => s.find((x) => x.name === name)?.env.DATABASE_URL;
    expect(url('api')).toBe('postgres://app@127.0.0.1/y');
    expect(url('general')).toBe('postgres://worker@127.0.0.1/y');
    expect(url('privacy')).toBe('postgres://privacy@127.0.0.1/y');
  });

  it('turns the Gmail group on only in the API and general worker, with fixture-only values', () => {
    expect(env('api').GMAIL_PUSH_SUBSCRIPTION).toBe(
      'projects/fixture-project/subscriptions/gmail-push',
    );
    expect(env('general').GMAIL_PUSH_TOPIC).toBe('projects/fixture-project/topics/gmail-push');
    expect(env('privacy').GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
    expect(env('web').GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
    // The client id is the fixture's own, never a real Google one.
    for (const name of ['api', 'general'])
      expect(env(name).GOOGLE_OAUTH_CLIENT_ID).toBe('fixture-client-id.apps.fixture.test');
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
});
