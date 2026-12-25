/** T-914: the phone's version and platform ride on every call to the API, and a 426 is reported. */
import { MOBILE_PLATFORM_HEADER, MOBILE_VERSION_HEADER } from '@autopilot/contracts';
import { memoryVault, scriptedBrowser, testPorts } from './testing/ports';
import type { SessionConfig } from './ports';
import { CONFIG } from './testing/setup';
import { stampApp } from './app-stamp';

const API = CONFIG.apiOrigin;

const IOS: SessionConfig = { ...CONFIG, platform: 'ios', appVersion: '1.4.2' };

function rig(status = 200, config: SessionConfig = IOS) {
  const seen: { url: string; headers: Headers }[] = [];
  let updates = 0;
  const base = testPorts({
    fetch: ((url: string, init?: RequestInit) => {
      seen.push({ url, headers: new Headers(init?.headers) });
      return Promise.resolve(new Response('{}', { status }));
    }) as typeof fetch,
    browser: scriptedBrowser(() => ({ type: 'cancel' })),
    vault: memoryVault(),
  });
  const ports = stampApp(
    {
      ...base,
      onUpdateRequired: () => {
        updates += 1;
      },
    },
    config,
  );
  return { ports, seen, updates: () => updates };
}

describe('app stamp (T-914)', () => {
  it('T-914: adds the version and platform to every call to the API and keeps the caller headers', async () => {
    const { ports, seen } = rig();
    await ports.fetch(`${API}/v1/auth/me`, { headers: { authorization: 'Bearer x', dpop: 'p' } });
    const h = seen[0]?.headers;
    expect(h?.get(MOBILE_VERSION_HEADER)).toBe('1.4.2');
    expect(h?.get(MOBILE_PLATFORM_HEADER)).toBe('ios');
    expect(h?.get('authorization')).toBe('Bearer x');
    expect(h?.get('dpop')).toBe('p');
  });

  it('T-914: sends nothing to another origin, and no version it cannot vouch for', async () => {
    const other = rig();
    await other.ports.fetch('https://files.example.test/blob');
    expect(other.seen[0]?.headers.get(MOBILE_VERSION_HEADER)).toBeNull();
    const bad = rig(200, { ...CONFIG, platform: 'android', appVersion: '1.4.2-beta' });
    await bad.ports.fetch(`${API}/v1/auth/me`);
    expect(bad.seen[0]?.headers.get(MOBILE_VERSION_HEADER)).toBeNull();
    expect(bad.seen[0]?.headers.get(MOBILE_PLATFORM_HEADER)).toBe('android');
  });

  it('T-914: a 426 from the API tells the app to show the update page, and is not retried', async () => {
    const refused = rig(426);
    const res = await refused.ports.fetch(`${API}/v1/auth/mobile/refresh`, { method: 'POST' });
    expect(res.status).toBe(426);
    expect(refused.updates()).toBe(1);
    expect(refused.seen).toHaveLength(1);
    const fine = rig(200);
    await fine.ports.fetch(`${API}/v1/auth/me`);
    expect(fine.updates()).toBe(0);
    // A 426 from some other host is not ours to act on.
    const foreign = rig(426);
    await foreign.ports.fetch('https://files.example.test/blob');
    expect(foreign.updates()).toBe(0);
  });
});
