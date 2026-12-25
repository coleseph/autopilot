/**
 * The `Call` a screen uses in the fake-API builds (T-908), and `null` in every other build until the
 * session is wired to screens. The flag is inlined at build time and Metro drops the module outside
 * those builds, so a release bundle holds no fake credential.
 */
import type { Call, Transport } from '@autopilot/app-client';
import type * as Fake from './fake-transport';
import type * as Runtime from './runtime';

export function isFakeApiBuild(): boolean {
  return process.env.EXPO_PUBLIC_APP_VARIANT === 'e2e' || process.env.EXPO_PUBLIC_FAKE_API === '1';
}

export function fakeCallIfBuilt(): Call | null {
  if (!isFakeApiBuild()) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fake = require('./fake-transport') as typeof Fake;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runtime = require('./runtime') as typeof Runtime;
  return fake.fakeCall(runtime.runtimeConfig().apiOrigin);
}

/** The data layer's pieces in the fake-API builds, `null` in every other build (same rule as above). */
export function fakeDataIfBuilt(): { readonly transport: Transport } | null {
  if (!isFakeApiBuild()) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fake = require('./fake-transport') as typeof Fake;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runtime = require('./runtime') as typeof Runtime;
  return { transport: fake.fakeTransport(runtime.runtimeConfig().apiOrigin) };
}
