/** Wires a real session to the fake auth API and test ports (T-910 part 2 tests). */
import { createSession, type Session } from '../session';
import type { SessionConfig, VaultState } from '../ports';
import { createFakeAuthApi, type FakeAuthApi } from './fake-api';
import { memoryFirstRun, memoryVault, scriptedBrowser, testPorts, type TestPorts } from './ports';

export const CONFIG: SessionConfig = {
  apiOrigin: 'https://api.example.test',
  webOrigin: 'https://app.example.test',
  deviceLabel: 'Test phone',
};

export interface Rig {
  readonly api: FakeAuthApi;
  readonly ports: TestPorts;
  readonly session: Session;
}

export function rig(
  input: { vault?: VaultState | null; firstRunMarked?: boolean; config?: SessionConfig } = {},
): Rig {
  let clockNow = (): number => Date.now();
  const api = createFakeAuthApi(CONFIG.apiOrigin, { now: () => clockNow() });
  const ports = testPorts({
    fetch: api.fetch,
    browser: scriptedBrowser((url, returnUrl) => api.page(url, returnUrl)),
    vault: memoryVault(input.vault ?? null),
    firstRun: memoryFirstRun(input.firstRunMarked ?? true),
  });
  clockNow = () => ports.clock.now();
  return { api, ports, session: createSession(ports, input.config ?? CONFIG) };
}

/** Starts a fresh install and signs in through the fake pages. */
export async function signedIn(): Promise<Rig> {
  const r = rig();
  await r.session.start();
  await r.session.signIn();
  return r;
}
