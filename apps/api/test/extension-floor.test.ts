import { EXTENSION_VERSION_HEADER } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { enforceExtensionFloor } from '../src/app';
import { as, testApp, testConfig, USER_A } from './helpers';

/** T-510 CO-8: an extension build below EXTENSION_MIN_VERSION is refused; web is unaffected. */
describe('minimum extension version', () => {
  const req = (audience: string | null, url: string, version?: string) => ({
    principal: audience === null ? null : { audience },
    headers: version === undefined ? {} : { [EXTENSION_VERSION_HEADER]: version },
    routeOptions: { url },
  });

  it('refuses old, missing and malformed versions from the extension and its token routes', () => {
    const refuse = (r: ReturnType<typeof req>) => () => {
      enforceExtensionFloor('1.4.0', r);
    };
    expect(refuse(req('extension', '/v1/jobs/save', '1.3.9'))).toThrow('no longer supported');
    expect(refuse(req('extension', '/v1/jobs/save'))).toThrow('no longer supported');
    expect(refuse(req('extension', '/v1/jobs/save', 'x'))).toThrow('no longer supported');
    expect(refuse(req(null, '/v1/auth/extension/token', '1.0'))).toThrow('no longer supported');
    expect(refuse(req(null, '/v1/auth/extension/refresh'))).toThrow('no longer supported');
  });

  it('lets current builds, web requests and an unset floor through', () => {
    expect(() => {
      enforceExtensionFloor('1.4.0', req('extension', '/v1/jobs/save', '1.4'));
    }).not.toThrow();
    expect(() => {
      enforceExtensionFloor('1.4.0', req('web', '/v1/jobs/save'));
    }).not.toThrow();
    expect(() => {
      enforceExtensionFloor('1.4.0', req(null, '/v1/optout'));
    }).not.toThrow();
    expect(() => {
      enforceExtensionFloor(undefined, req('extension', '/v1/jobs/save'));
    }).not.toThrow();
  });

  it('answers 403 upgrade_required through the app, before any route runs', async () => {
    const app = await testApp({ config: testConfig({ EXTENSION_MIN_VERSION: '2.0' }) });
    const old = await app.inject({
      method: 'GET',
      url: '/v1/widgets',
      headers: as(USER_A, { 'x-test-audience': 'extension', [EXTENSION_VERSION_HEADER]: '1.9' }),
    });
    expect(old.statusCode).toBe(403);
    expect(JSON.stringify(old.json())).toContain('upgrade_required');
    const web = await app.inject({ method: 'GET', url: '/v1/widgets', headers: as(USER_A) });
    expect(web.statusCode).toBe(200);
  });

  it('refuses a malformed floor at startup', () => {
    expect(() => testConfig({ EXTENSION_MIN_VERSION: 'latest' })).toThrow();
  });
});
