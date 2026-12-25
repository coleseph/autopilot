/**
 * Installs the e2e-only guard (T-908). `EXPO_PUBLIC_APP_VARIANT` is inlined at build time, so in
 * every build but the e2e one the branch below is dead code and Metro drops it, together with the
 * guard module it requires (`release-bundle.e2e.test.ts` proves this for the prod variant).
 */
import type * as Egress from './e2e-egress';
import type * as Runtime from './runtime';

export function installE2eIfBuilt(): void {
  if (process.env.EXPO_PUBLIC_APP_VARIANT !== 'e2e') return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const egress = require('./e2e-egress') as typeof Egress;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runtime = require('./runtime') as typeof Runtime;
  egress.installE2eEgress(runtime.runtimeConfig().apiOrigin);
}
