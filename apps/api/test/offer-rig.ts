/** Sign-up from the start page over real Postgres, the fake identity provider and a memory key store (T-869). */
import { randomInt, randomUUID } from 'node:crypto';
import type { ClaimInput, GuestOffer } from '@autopilot/contracts';
import type { DataAccessHandle } from '@autopilot/db';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { createAiConsentService } from '../src/ai-consent/service';
import { buildApp } from '../src/app';
import { createDbIdentityStore } from '../src/auth/db-stores';
import type { FakeProvider } from '../src/auth/fake-provider';
import { createOnboardingService } from '../src/onboarding/service';
import { createPreferencesService } from '../src/preferences/service';
import { createProfilesService } from '../src/profiles/service';
import { buildGuestOffer, buildStart } from '../src/start/build';
import { StartLimits } from '../src/start/meter';
import type { AppDeps } from '../src/deps';
import { createTestAuth, realResolver } from './auth-helpers';
import { testConfig, testDeps } from './helpers';
import { breakable } from './start-rig';

export async function offerRig(
  data: DataAccessHandle,
  over: Partial<AppDeps> = {},
  signUp: 'open' | 'invited' = 'open',
) {
  const auth = createTestAuth();
  const memory = new MemoryKv(() => auth.now());
  const { kv, broken } = breakable(memory);
  const identities = createDbIdentityStore(data, { PUBLIC_SIGNUP: String(signUp === 'open') });
  const services = { ...auth.services, kv, identities };
  const base = testDeps({ config: testConfig() });
  const logger = over.logger ?? base.logger;
  const profiles = createProfilesService();
  const app = await buildApp({
    ...base,
    db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
    auth: services,
    principals: realResolver({ ...auth, services }),
    profiles,
    preferences: createPreferencesService(),
    aiConsent: createAiConsentService(),
    onboarding: createOnboardingService({
      answers: { selfIdComplete: () => Promise.resolve(false) },
      aiConsent: createAiConsentService(),
    }),
    start: buildStart({ data, kv, limits: StartLimits.parse({}), logger }),
    guestOffer: buildGuestOffer({
      data,
      kv,
      logger,
      markKey: services.secrets.contextKey,
      services: { profiles },
    }),
    ...over,
  });
  return {
    app,
    kv,
    memory,
    broken,
    provider: auth.provider,
    inviteKey: services.secrets.inviteKey,
    advance: (ms: number) => {
      auth.advance(ms);
    },
  };
}

export interface Res<T = unknown> {
  readonly status: number;
  readonly body: T;
  readonly raw: string;
}

/** A browser with a cookie jar that can hold a visitor and then sign in. */
export class Person {
  /** An address of its own per request, so that the sign-in limits stay out of these tests. */
  private get address(): string {
    return `10.${[0, 1, 2].map(() => String(randomInt(255))).join('.')}`;
  }
  readonly jar = new Map<string, string>();
  readonly providerUser: string;
  constructor(
    private readonly rig: { app: FastifyInstance; provider: FakeProvider },
    readonly email = `${randomUUID()}@example.test`,
    providerUser?: string,
  ) {
    this.providerUser = providerUser ?? `user_${randomUUID()}`;
  }

  async send<T = unknown>(method: string, url: string, body?: object): Promise<Res<T>> {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const csrf = this.jar.get('__Host-ap_csrf');
    const res = await this.rig.app.inject({
      method: method as 'GET',
      url,
      remoteAddress: this.address,
      headers: {
        ...(cookie === '' ? {} : { cookie }),
        ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }),
      },
      ...(body ? { payload: body } : {}),
    });
    for (const line of [res.headers['set-cookie'] ?? []].flat()) {
      const [pair = ''] = line.split(';');
      const at = pair.indexOf('=');
      const value = pair.slice(at + 1);
      if (value === '' || /Max-Age=0/.test(line)) this.jar.delete(pair.slice(0, at));
      else this.jar.set(pair.slice(0, at), value);
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      // Not JSON: the test looks at `raw`.
    }
    return { status: res.statusCode, body: parsed as T, raw: res.body };
  }

  get token(): string | undefined {
    return this.jar.get('__Host-ap_start');
  }
  set token(value: string | undefined) {
    if (value === undefined) this.jar.delete('__Host-ap_start');
    else this.jar.set('__Host-ap_start', value);
  }
  say = (set: object) => this.send('PUT', '/v1/start/facts', { noticeVersion: 1, set });
  begin = async (): Promise<string> => {
    const res = await this.send<{ authorizationUrl: string }>('GET', '/v1/auth/sign-in');
    return new URL(res.body.authorizationUrl).searchParams.get('state') ?? '';
  };
  finish = (state: string) => {
    const code = randomUUID();
    const user = { id: this.providerUser, email: this.email, emailVerified: true };
    this.rig.provider.registerUser(user);
    this.rig.provider.script(code, { user, authMethod: 'google' });
    return this.send<{ status: string; keep: boolean }>(
      'GET',
      `/v1/auth/callback?code=${code}&state=${state}`,
    );
  };
  signIn = async () => this.finish(await this.begin());
  offer = async () => {
    const res = await this.send<{ offer: GuestOffer | null }>('GET', '/v1/guest-offer');
    if (res.status !== 200) throw new Error(res.raw);
    return res.body.offer;
  };
  claim = (seen: string, eligibility: ClaimInput['eligibility'] = {}) =>
    this.send<{ is: string; profileId?: string }>('POST', '/v1/guest-offer', { seen, eligibility });
  discard = () => this.send('DELETE', '/v1/guest-offer');
}
