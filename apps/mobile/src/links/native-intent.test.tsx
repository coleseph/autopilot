jest.mock('../config/runtime', () => ({
  runtimeConfig: () => ({
    variant: 'dev',
    apiOrigin: 'https://api.example.com',
    webOrigin: 'https://app.example.com',
  }),
}));

import { redirectSystemPath } from '../app/+native-intent';

const ID = '018f0001-0000-7000-8000-000000000001';

describe('system links (T-915)', () => {
  it('T-915 AC 3: a link at cold start and a link while running both become a route', () => {
    const origin = 'https://app.example.com';
    for (const initial of [true, false]) {
      expect(redirectSystemPath({ path: `${origin}/applications/${ID}`, initial })).toBe(
        `/applications/${ID}`,
      );
      expect(redirectSystemPath({ path: `${origin}/nope`, initial })).toBe('/today');
    }
  });

  it('T-915 AC 3: opening the app from the launcher shows its own start screen, not Today', () => {
    for (const path of [
      '',
      '/',
      'com.autopilotjobs.app.e2e://',
      'com.autopilotjobs.app://',
      'com.autopilotjobs.app:///',
    ])
      expect(redirectSystemPath({ path, initial: true })).toBe('/');
  });

  it('T-915 AC 3: a custom-scheme link that names a path is refused, not opened', () => {
    for (const path of [
      'com.autopilotjobs.app://applications/x',
      'javascript:alert(1)',
      'https://',
    ]) {
      expect(redirectSystemPath({ path, initial: true })).toBe('/today');
    }
  });
});
