/**
 * The transport of the fake-API builds (T-908): the e2e variant and the screenshot export. It sends
 * the fake API's own bearer (`fake.<user id>`), which no real API accepts, so a build that holds it
 * cannot sign anything in. Metro resolves this module to an empty one in every other build
 * (`metro.config.cjs`; `release-bundle.e2e.test.ts` proves it).
 */
import { getRandomBytes } from 'expo-crypto';
import { run, type Call, type Transport } from '@autopilot/app-client';

export const FAKE_BEARER = 'Bearer fake.018f0000-0000-7000-8000-0000000000a1';

export function fakeTransport(apiOrigin: string): Transport {
  return {
    kind: 'bearer',
    preflight: () => null,
    options: () =>
      Promise.resolve({
        baseUrl: apiOrigin,
        getAuth: () => ({ authorization: FAKE_BEARER }),
        validateResponses: true,
      }),
    randomBytes: (n) => getRandomBytes(n),
  };
}

export const fakeCall =
  (apiOrigin: string): Call =>
  (fn) =>
    run(fakeTransport(apiOrigin), fn);
