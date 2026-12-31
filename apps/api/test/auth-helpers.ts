import { LocalEs256Signer } from '../src/auth/jwt';
import { MemoryAudit } from '../src/auth/audit';
import { FakeProvider } from '../src/auth/fake-provider';
import { MemoryKv } from '@autopilot/kv';
import { deriveCounterSubkeys } from '../src/auth/subkeys';
import { MemoryDevices, MemoryIdentities, MemoryPairings } from '../src/auth/memory-stores';
import { createPrincipalResolver } from '../src/auth/principal';
import { EXTENSION_AUDIENCE, type AuthServices } from '../src/auth/services';

export { EXTENSION_AUDIENCE };

/** The one app link the test stack allows a mobile pairing to return to (T-901 T7). */
export const MOBILE_REDIRECT_URI = 'https://app.autopilot.test/m/callback';

/** Deterministic, low-entropy 32-character test value (never a real secret; keeps scanners quiet). */
const testSecret = (name: string): string => `${name}-`.padEnd(32, 'x');
const { lockout, device, invite } = deriveCounterSubkeys(testSecret('counter'));
const testSubkeys = { lockoutKey: lockout, deviceKey: device, inviteKey: invite };

export interface TestAuth {
  readonly services: AuthServices;
  readonly provider: FakeProvider;
  readonly audit: MemoryAudit;
  readonly kv: MemoryKv;
  readonly identities: MemoryIdentities;
  readonly pairings: MemoryPairings;
  readonly devices: MemoryDevices;
  readonly signer: LocalEs256Signer;
  /** Advance the shared clock. */
  advance(ms: number): void;
  now(): number;
}

/** A complete in-memory auth stack with one controllable clock. */
export function createTestAuth(start = Date.now()): TestAuth {
  let t = start;
  const now = () => t;
  const provider = new FakeProvider(now);
  const audit = new MemoryAudit();
  const kv = new MemoryKv(now);
  const identities = new MemoryIdentities();
  const pairings = new MemoryPairings(now);
  const devices = new MemoryDevices();
  const signer = new LocalEs256Signer('test-key-1');
  const services: AuthServices = {
    provider,
    kv,
    audit,
    identities,
    pairings,
    devices,
    signer,
    verifierKeys: { publicKeys: new Map([[signer.kid, signer.publicKey]]) },
    secrets: {
      grantKey: testSecret('grant'),
      csrfKey: testSecret('csrf'),
      contextKey: testSecret('context'),
      refreshPepper: testSecret('pepper'),
      ...testSubkeys,
    },
    issuer: 'https://api.autopilot.test',
    mobileRedirectUris: [MOBILE_REDIRECT_URI],
    redirectUri: 'https://app.autopilot.test/v1/auth/callback',
    now,
  };
  return {
    services,
    provider,
    audit,
    kv,
    identities,
    pairings,
    devices,
    signer,
    advance: (ms) => void (t += ms),
    now,
  };
}

export const realResolver = (auth: TestAuth) => createPrincipalResolver(auth.services);
