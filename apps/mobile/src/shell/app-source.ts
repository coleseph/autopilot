/**
 * Which data layer this build mounts at the root (T-912 part 4). Read once, at start.
 *
 * A fake-API build (T-908) gets the fake transport. Any other build gets the T-910 session over
 * T-911's vault and device key (`makeAppSession`, T-910 part 3b) once `isSessionReady()`.
 */
import { fakeTransportIfBuilt } from '../config/fake-call';
import { isSessionReady } from '../session/ready';
import type { AppSource } from './app-data';
import { makeAppSession } from '../security/native-session';

export interface SourceDeps {
  readonly fakeTransport: typeof fakeTransportIfBuilt;
  readonly ready: () => boolean;
  /** The session, its step-up and the app lock (T-910 part 3b); null builds none. */
  readonly makeSession: (() => Extract<AppSource, { kind: 'session' }>) | null;
}

const DEFAULT_DEPS: SourceDeps = {
  fakeTransport: fakeTransportIfBuilt,
  ready: isSessionReady,
  makeSession: makeAppSession,
};

export function appSource(deps: SourceDeps = DEFAULT_DEPS): AppSource {
  const fake = deps.fakeTransport();
  if (fake !== null) return { kind: 'fake', transport: fake };
  if (!deps.ready() || deps.makeSession === null) return { kind: 'none' };
  return deps.makeSession();
}
