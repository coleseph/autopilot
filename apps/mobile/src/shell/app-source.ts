/**
 * Which data layer this build mounts at the root (T-912 part 4). Read once, at start.
 *
 * A fake-API build (T-908) gets the fake transport. Any other build gets the T-910 session once
 * sign-in can be turned on (`isSessionReady`): T-910 part 3b supplies `makeSession`, built from
 * T-911's vault and device key. Until then the build mounts `none`, which sends nothing.
 */
import { fakeTransportIfBuilt } from '../config/fake-call';
import { isSessionReady } from '../session/ready';
import type { AppSource } from './app-data';

export interface SourceDeps {
  readonly fakeTransport: typeof fakeTransportIfBuilt;
  readonly ready: () => boolean;
  /** The signed-in session, its step-up and the app lock; null until T-910 part 3b. */
  readonly makeSession: (() => Extract<AppSource, { kind: 'session' }>) | null;
}

const DEFAULT_DEPS: SourceDeps = {
  fakeTransport: fakeTransportIfBuilt,
  ready: isSessionReady,
  makeSession: null,
};

export function appSource(deps: SourceDeps = DEFAULT_DEPS): AppSource {
  const fake = deps.fakeTransport();
  if (fake !== null) return { kind: 'fake', transport: fake };
  if (!deps.ready() || deps.makeSession === null) return { kind: 'none' };
  return deps.makeSession();
}
