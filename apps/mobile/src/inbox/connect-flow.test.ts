/** T-926: the phone's Gmail connect, with the browser and the API faked (no Google, no network). */
import { run, type Call, type Transport } from '@autopilot/app-client';
import type { Browser, BrowserResult } from '../session/ports';
import { webCrypto } from '../session/testing/ports';
import { connectGmail } from './connect-flow';

const WEB = 'https://app.example.test';
const STATE = `m.${'S'.repeat(32)}`;
const TICKET = 'T'.repeat(32);
const NONCE = 'N'.repeat(43);
const STATUS = {
  offered: true,
  connected: true,
  status: 'active',
  mode: 'dry_run',
  connectedAt: '2027-01-15T12:00:00.000Z',
  lastSyncAt: null,
};

interface Seen {
  readonly key: string;
  readonly body: Record<string, string>;
}

function rig(answers: Record<string, { status: number; body: unknown }>) {
  const seen: Seen[] = [];
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init: RequestInit) => {
          const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
          seen.push({
            key,
            body: typeof init.body === 'string' ? (JSON.parse(init.body) as never) : {},
          });
          const answer = answers[key];
          if (answer === undefined) return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve(
            new Response(JSON.stringify(answer.body), {
              status: answer.status,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }) as unknown as typeof fetch,
      }),
  };
  const call: Call = (fn) => run(transport, fn);
  return { seen, call };
}

const START = 'POST /v1/inbox/gmail/connect/mobile';
const COMPLETE = 'POST /v1/inbox/gmail/callback/mobile';
const CANCEL = 'POST /v1/inbox/gmail/connect/mobile/cancel';
const started = (url = `${WEB}/m/gmail-start?t=${TICKET}`) => ({
  status: 200,
  body: { url, state: STATE },
});

function browser(result: BrowserResult) {
  const opened: { url: string; returnUrl: string; ephemeral: boolean | undefined }[] = [];
  const b: Browser = {
    openAuthSession(url, returnUrl, options) {
      opened.push({ url, returnUrl, ephemeral: options?.ephemeral });
      return Promise.resolve(result);
    },
  };
  return { opened, b };
}
const back = (qs: string, base = `${WEB}/m/gmail-return`): BrowserResult => ({
  type: 'success',
  url: `${base}${qs}`,
});
const names = (r: ReturnType<typeof rig>) => r.seen.map((s) => s.key);

async function sha256b64url(v: string): Promise<string> {
  return Buffer.from(await webCrypto.sha256(new TextEncoder().encode(v))).toString('base64url');
}

describe('connectGmail (T-926)', () => {
  it('opens the hand-off in an ephemeral session and finishes with the verifier and the return nonce', async () => {
    const r = rig({
      [START]: started(),
      [COMPLETE]: { status: 200, body: { ...STATUS, declined: false } },
    });
    const br = browser(back(`?r=${NONCE}`));
    const out = await connectGmail({
      browser: br.b,
      crypto: webCrypto,
      call: r.call,
      webOrigin: WEB,
    });
    expect(out).toEqual({ kind: 'connected' });
    expect(br.opened).toEqual([
      {
        url: `${WEB}/m/gmail-start?t=${TICKET}`,
        returnUrl: `${WEB}/m/gmail-return`,
        ephemeral: true,
      },
    ]);
    expect(names(r)).toEqual([START, COMPLETE]);
    const challenge = r.seen[0]?.body.clientChallenge ?? '';
    const done = r.seen[1]?.body ?? {};
    expect(done).toMatchObject({ state: STATE, returnNonce: NONCE });
    // The verifier goes only to the API, and it is the one the challenge came from.
    expect(await sha256b64url(done.clientVerifier ?? '')).toBe(challenge);
    expect(br.opened[0]?.url).not.toContain(done.clientVerifier ?? 'x');
  });

  it('reports a decline as declined, with nothing connected', async () => {
    const r = rig({
      [START]: started(),
      [COMPLETE]: {
        status: 200,
        body: {
          offered: true,
          connected: false,
          status: 'not_connected',
          mode: null,
          connectedAt: null,
          lastSyncAt: null,
          declined: true,
        },
      },
    });
    const out = await connectGmail({
      browser: browser(back(`?r=${NONCE}`)).b,
      crypto: webCrypto,
      call: r.call,
      webOrigin: WEB,
    });
    expect(out).toEqual({ kind: 'declined' });
  });

  it('drops the flow when the browser closes with no answer', async () => {
    const r = rig({ [START]: started(), [CANCEL]: { status: 200, body: { ok: true } } });
    const out = await connectGmail({
      browser: browser({ type: 'cancel' }).b,
      crypto: webCrypto,
      call: r.call,
      webOrigin: WEB,
    });
    expect(out).toEqual({ kind: 'cancelled' });
    expect(names(r)).toEqual([START, CANCEL]);
    expect(r.seen[1]?.body).toEqual({ state: STATE });
  });

  it('never opens a hand-off page that is not ours, and drops the flow', async () => {
    for (const url of [
      'https://evil.example.test/m/gmail-start?t=' + TICKET,
      `${WEB}/m/other?t=${TICKET}`,
      `${WEB}/m/gmail-start?t=short`,
      `${WEB}/m/gmail-start?t=${TICKET}&x=1`,
      `${WEB}/m/gmail-start?t=${TICKET}#frag`,
      'not a url',
    ]) {
      const r = rig({ [START]: started(url), [CANCEL]: { status: 200, body: { ok: true } } });
      const br = browser(back(`?r=${NONCE}`));
      const out = await connectGmail({
        browser: br.b,
        crypto: webCrypto,
        call: r.call,
        webOrigin: WEB,
      });
      expect([url, out]).toEqual([url, { kind: 'failed', reason: 'bad_link' }]);
      expect([url, br.opened]).toEqual([url, []]);
      expect([url, names(r)]).toEqual([url, [START, CANCEL]]);
    }
  });

  it('refuses a return that is not our claimed link with a well-formed nonce, and drops the flow', async () => {
    for (const result of [
      back(''),
      back('?r=short'),
      back(`?r=${NONCE}&code=abc`),
      back(`?r=${NONCE}#x`),
      back(`?r=${NONCE}`, 'https://evil.example.test/m/gmail-return'),
      back(`?r=${NONCE}`, `${WEB}/m/callback`),
    ]) {
      const r = rig({ [START]: started(), [CANCEL]: { status: 200, body: { ok: true } } });
      const out = await connectGmail({
        browser: browser(result).b,
        crypto: webCrypto,
        call: r.call,
        webOrigin: WEB,
      });
      expect(out).toEqual({ kind: 'failed', reason: 'bad_link' });
      expect(names(r)).toEqual([START, CANCEL]);
    }
  });

  it('turns a refused start or finish into a failure reason, never the API message', async () => {
    const down = rig({
      [START]: {
        status: 503,
        body: { error: { code: 'unavailable', message: 'm', traceId: 'a'.repeat(32) } },
      },
    });
    const first = await connectGmail({
      browser: browser({ type: 'cancel' }).b,
      crypto: webCrypto,
      call: down.call,
      webOrigin: WEB,
    });
    expect(first).toEqual({ kind: 'failed', reason: 'unavailable' });
    const refused = rig({
      [START]: started(),
      [COMPLETE]: {
        status: 403,
        body: { error: { code: 'forbidden', message: 'm', traceId: 'a'.repeat(32) } },
      },
    });
    const second = await connectGmail({
      browser: browser(back(`?r=${NONCE}`)).b,
      crypto: webCrypto,
      call: refused.call,
      webOrigin: WEB,
    });
    expect(second.kind).toBe('failed');
  });
});
