/** T-910 part 3: origins are normalised once, so a trailing slash or a capital cannot break a check. */
import { FILE_ID } from '@autopilot/app-client/testing';
import { callRoute, filesGet } from '@autopilot/contracts';
import { fromBase64url } from './encoding';
import { normaliseSessionConfig } from './ports';
import { CONFIG, rig } from './testing/setup';

describe('T-910 session config', () => {
  it('reduces each origin to new URL(x).origin', () => {
    expect(
      normaliseSessionConfig({
        ...CONFIG,
        apiOrigin: 'https://API.Example.test/',
        webOrigin: 'https://app.example.test:443',
      }),
    ).toEqual(CONFIG);
  });

  it.each([
    ['not a URL', 'api.example.test'],
    ['another scheme', 'ftp://api.example.test'],
    ['a path', 'https://api.example.test/v1'],
    ['a query', 'https://api.example.test/?x=1'],
    ['a fragment', 'https://api.example.test/#x'],
    ['credentials', 'https://u:p@api.example.test'],
  ])('refuses an API origin with %s', (_what, apiOrigin) => {
    expect(() => normaliseSessionConfig({ ...CONFIG, apiOrigin })).toThrow(TypeError);
  });

  it('a session built with a trailing slash and a capital still signs in and refreshes on its own API', async () => {
    const r = rig({
      config: {
        ...CONFIG,
        apiOrigin: 'https://API.example.test/',
        webOrigin: 'https://app.example.test/',
      },
    });
    await r.session.start();
    await r.session.signIn();
    expect(r.session.view().state).toBe('signed_in');
    expect(r.ports.browser.opened[0]?.returnUrl).toBe(`${CONFIG.webOrigin}/m/callback`);
    r.api.expireAccess();
    const opts = await r.session.transport.options();
    expect(opts).toMatchObject({ baseUrl: CONFIG.apiOrigin });
    await callRoute(filesGet, { params: { id: FILE_ID } }, opts);
    const refresh = r.api.sent.find((s) => s.url.endsWith('/v1/auth/mobile/refresh'));
    expect(refresh?.url).toBe(`${CONFIG.apiOrigin}/v1/auth/mobile/refresh`);
    // The proof names the same URL, so the API's htu check passes.
    const dpop = refresh?.headers['dpop'] ?? '';
    const claims = JSON.parse(
      new TextDecoder().decode(fromBase64url(dpop.split('.')[1] ?? '') ?? new Uint8Array()),
    ) as {
      htu: string;
    };
    expect(claims.htu).toBe(refresh?.url);
  });
});
