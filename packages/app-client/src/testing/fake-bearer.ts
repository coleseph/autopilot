// A fake bearer transport (T-904 D4) that passes the transport contract, and planted variants that
// each break one rule, so the cases are proved able to fail. T-910 builds the real one on the
// phone and runs the same cases against it. Not for production: tokens here are plain strings.
import type { ClientOptions } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';
import { createGrantStore, type StepUpGrant } from '../step-up.js';
import type { Transport } from '../transport.js';
import type { ContractHarness, HarnessConfig } from './contract.js';
import { CLEAN_FILE, createNetwork, type Req } from './network.js';

export type Quirk =
  'dropTraceparent' | 'cookieAsBearer' | 'refreshTwice' | 'retryForever' | 'acceptForeignGrant';

const MARKER = 'step-up-marker';
const REFRESH_PATH = '/v1/auth/mobile/refresh';

export function fakeBearerHarness(config: HarnessConfig, quirk?: Quirk): ContractHarness {
  const net = createNetwork();
  const store = createGrantStore<string>();
  let serverToken = 'access-1';
  let clientToken = 'access-1';
  let refreshes = 0;
  let override: { status: number; body: unknown } | 'down' | null = null;
  let counter = 0;
  let refreshing: Promise<void> | null = null;

  net.script((req: Req) => {
    if (override === 'down') return 'network_error';
    if (req.url.endsWith(REFRESH_PATH)) {
      refreshes += 1;
      serverToken = `access-${refreshes + 1}`;
      return { status: 200, body: { accessToken: serverToken } };
    }
    if (override) return override;
    return req.headers.authorization === `Bearer ${serverToken}`
      ? { status: 200, body: CLEAN_FILE }
      : { status: 401, body: { error: { code: 'unauthenticated', message: 'x', traceId: 't' } } };
  });

  const refresh = async (origin: string): Promise<void> => {
    const res = await net.fetch(`${origin}${REFRESH_PATH}`, { method: 'POST' });
    const body = (await res.json()) as { accessToken: string };
    clientToken = body.accessToken;
    if (quirk === 'refreshTwice') {
      const again = await net.fetch(`${origin}${REFRESH_PATH}`, { method: 'POST' });
      clientToken = ((await again.json()) as { accessToken: string }).accessToken;
    }
  };

  const headersWith = (init: RequestInit | undefined, token: string, extra: string | undefined) => {
    const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) };
    headers.authorization = `Bearer ${token}`;
    if (quirk === 'cookieAsBearer') headers.cookie = token;
    if (quirk === 'dropTraceparent') delete headers.traceparent;
    if (extra !== undefined) headers['x-step-up'] = extra;
    return headers;
  };

  const transport: Transport = {
    kind: 'bearer',
    preflight(): FailureReason | null {
      if (config.origin === undefined) return 'unavailable';
      return config.signedIn ? null : 'signed_out';
    },
    options(grant?: StepUpGrant): Promise<ClientOptions> {
      const origin = config.origin ?? '';
      let extra: string | undefined;
      if (grant) extra = quirk === 'acceptForeignGrant' ? MARKER : store.redeem(grant);
      const send = async (url: string | URL, init?: RequestInit): Promise<Response> => {
        const sent = clientToken;
        const first = await net.fetch(url, { ...init, headers: headersWith(init, sent, extra) });
        if (first.status !== 401) return first;
        for (let attempt = 0; attempt < (quirk === 'retryForever' ? 1000 : 1); attempt += 1) {
          if (clientToken === sent || quirk === 'retryForever') {
            refreshing ??= refresh(origin).finally(() => {
              refreshing = null;
            });
            await refreshing;
          }
          const retry = await net.fetch(url, {
            ...init,
            headers: headersWith(init, clientToken, extra),
          });
          if (retry.status !== 401) return retry;
        }
        return first;
      };
      return Promise.resolve({
        baseUrl: origin,
        fetch: send as typeof fetch,
        getAuth: () => ({}),
        validateResponses: true,
      });
    },
    randomBytes(n) {
      // Counter bytes: non-zero and distinct per call, enough for a fake.
      counter += 1;
      return Uint8Array.from({ length: n }, (_, i) => ((counter * 31 + i * 7) % 255) + 1);
    },
    ...(config.traceId ? { traceId: config.traceId } : {}),
  };

  return {
    transport,
    requests: net.requests,
    secrets: ['access-1', 'access-2'],
    grantMarker: MARKER,
    grant: () => store.issue(MARKER),
    foreignGrant: () => createGrantStore<string>().issue('other'),
    respond: (status, body) => {
      override = { status, body };
    },
    failNetwork: () => {
      override = 'down';
    },
    refreshCount: () => refreshes,
    expireToken: () => {
      serverToken = 'rotated-on-server';
    },
  };
}
