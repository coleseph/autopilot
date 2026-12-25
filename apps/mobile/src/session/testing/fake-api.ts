/**
 * A fake of the API's mobile auth routes and the web hand-off pages (T-910 part 2 tests 1, 2, 3
 * and 5). It checks what the real ones check that the phone can get wrong: the S256 challenge,
 * the proof's signature, `htu` and `ath`, and token rotation. Test 4 covers the real API.
 */
import { CLEAN_FILE, FILE_ID } from '@autopilot/app-client/testing';
import type { DevicePublicJwk } from '@autopilot/contracts';
import { base64url, formDecode, formEncode, fromBase64url, utf8 } from '../encoding';
import type { BrowserResult } from '../ports';
import { webCrypto } from './ports';

export const USER_ID = '018f0000-0000-7000-8000-0000000000a1';

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** `hang`: never answers until the caller aborts. */
type RefreshAnswer = 'ok' | 'lose' | 'down' | 'hang' | number;

export interface FakeAuthApi {
  readonly fetch: typeof fetch;
  readonly sent: Sent[];
  /** Plays /m/pair: approves and returns the code, unless told otherwise. */
  page(url: string, returnUrl: string): Promise<BrowserResult>;
  /** What the next refreshes do, in order; then 'ok'. */
  refreshes(...answers: RefreshAnswer[]): void;
  /** Every API call other than refresh answers this status (and body, if given). */
  answerCalls(status: number | null, body?: unknown): void;
  /** A pairing made without the browser, for the transport contract (proofs unchecked). */
  seed(): { accessToken: string; refreshToken: string; expiresIn: number };
  linkPending(value: boolean): void;
  /** The server forgets the access token (it expired there). */
  expireAccess(): void;
  /** Disconnect the phone from another device. */
  revoke(): void;
  refreshCount(): number;
  /** Tokens it ever issued: what a scan for leaks looks for. */
  readonly issued: { access: string[]; refresh: string[] };
  pageAnswer(answer: 'approve' | 'decline' | 'wrong_state' | 'cancel'): void;
  /** Step-up grants it ever issued (T-913 tests). */
  readonly grants: string[];
  /** Calls under /v1/guarded/ answer step_up_required until they carry a grant it issued. */
  guardedAnswersEnroll(value: boolean): void;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (status: number, code: string) =>
  json(status, { error: { code, message: 'x', traceId: '0'.repeat(32), details: [] } });

const CODE_FOR: Readonly<Record<number, string>> = {
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'pending_deletion',
  404: 'not_found',
  429: 'rate_limited',
  500: 'internal',
  503: 'unavailable',
};
const failWith = (status: number) => fail(status, CODE_FOR[status] ?? 'internal');
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const newPid = () => `018f0000-0000-7000-8000-${hex(webCrypto.randomBytes(6))}`;

/** The API's REFRESH_GRACE_MS: a repeat of a just-rotated token gets a sibling. */
const GRACE_MS = 10_000;

type PageMode = 'approve' | 'decline' | 'wrong_state' | 'cancel';

/** Everything the fake server holds. */
interface Server {
  readonly apiOrigin: string;
  readonly checkProofs: boolean;
  readonly now: () => number;
  readonly sent: Sent[];
  readonly issued: { access: string[]; refresh: string[] };
  readonly codes: Map<string, string>;
  /** Step-up tickets and one-time codes, each with the PKCE challenge it binds (T-913). */
  readonly tickets: Map<string, string>;
  readonly stepCodes: Map<string, string>;
  readonly grants: string[];
  enroll: boolean;
  pairing: { pid: string; jwk: DevicePublicJwk | null } | null;
  access: string | null;
  refresh: string | null;
  previous: { token: string; at: number } | null;
  callStatus: number | null;
  callBody: unknown;
  refreshCount: number;
  queue: RefreshAnswer[];
  pending: boolean;
  pageMode: PageMode;
  n: number;
}

function mint(s: Server, pid: string) {
  s.n += 1;
  const payload = base64url(utf8(JSON.stringify({ sub: USER_ID, pid, n: s.n })));
  s.access = `eyJhbGciOiJFUzI1NiJ9.${payload}.${base64url(webCrypto.randomBytes(8))}`;
  s.refresh = `ap_mrt_${base64url(webCrypto.randomBytes(32))}`;
  s.issued.access.push(s.access);
  s.issued.refresh.push(s.refresh);
  return { accessToken: s.access, refreshToken: s.refresh, expiresIn: 900 };
}

async function proofOk(s: Server, dpop: string | undefined, token: string): Promise<boolean> {
  if (!s.checkProofs) return true;
  const jwk = s.pairing?.jwk;
  if (dpop === undefined || jwk == null) return false;
  const [h, b, sig] = dpop.split('.').map((part) => fromBase64url(part));
  if (h == null || b == null || sig == null) return false;
  const key = await globalThis.crypto.subtle.importKey(
    'jwk',
    { ...jwk, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const signed = dpop.slice(0, dpop.lastIndexOf('.'));
  const valid = await globalThis.crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    Uint8Array.from(sig),
    Uint8Array.from(utf8(signed)),
  );
  const claims = JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>;
  const ath = base64url(await webCrypto.sha256(utf8(token)));
  return (
    valid &&
    claims.htm === 'POST' &&
    claims.htu === `${s.apiOrigin}/v1/auth/mobile/refresh` &&
    claims.ath === ath &&
    typeof claims.jti === 'string'
  );
}

async function tokenRoute(s: Server, req: Sent): Promise<Response> {
  const b = JSON.parse(req.body) as Record<string, unknown>;
  const code = typeof b.code === 'string' ? b.code : '';
  const verifier = typeof b.codeVerifier === 'string' ? b.codeVerifier : '';
  const challenge = s.codes.get(code);
  s.codes.delete(code);
  const expected = base64url(await webCrypto.sha256(utf8(verifier)));
  if (challenge === undefined || challenge !== expected) return failWith(400);
  const pid = newPid();
  s.pairing = { pid, jwk: b.devicePublicJwk as DevicePublicJwk };
  return json(200, mint(s, pid));
}

const hang = (signal: AbortSignal | null | undefined): Promise<'down'> =>
  new Promise((resolve) => {
    signal?.addEventListener('abort', () => {
      resolve('down');
    });
  });

async function refreshRoute(
  s: Server,
  req: Sent,
  signal?: AbortSignal | null,
): Promise<Response | 'down'> {
  const answer = s.queue.shift() ?? 'ok';
  if (answer === 'down') return 'down';
  if (answer === 'hang') return hang(signal);
  if (typeof answer === 'number') return failWith(answer);
  const raw = (JSON.parse(req.body) as Record<string, unknown>).refreshToken;
  const token = typeof raw === 'string' ? raw : '';
  const inGrace = s.previous?.token === token && s.now() - s.previous.at < GRACE_MS;
  const known = s.pairing !== null && (token === s.refresh || inGrace);
  if (!known || !(await proofOk(s, req.headers.dpop, token))) return failWith(401);
  s.refreshCount += 1;
  if (!inGrace) s.previous = { token, at: s.now() };
  const pair = mint(s, s.pairing?.pid ?? '');
  return answer === 'lose' ? 'down' : json(200, pair);
}

function bearerRoute(s: Server, req: Sent, path: string): Response | Promise<Response> {
  if (s.callStatus !== null)
    return s.callBody === undefined ? failWith(s.callStatus) : json(s.callStatus, s.callBody);
  if (s.access === null || req.headers.authorization !== `Bearer ${s.access}`) return failWith(401);
  if (path === '/v1/auth/me')
    return json(200, {
      userId: USER_ID,
      audience: 'mobile',
      stepUpFresh: false,
      linkPending: s.pending,
    });
  if (req.method === 'DELETE' && path === `/v1/auth/devices/${s.pairing?.pid ?? '-'}`) {
    s.pairing = null;
    s.access = s.refresh = null;
    return json(200, { ok: true });
  }
  if (path === `/v1/files/${FILE_ID}`) return json(200, CLEAN_FILE);
  if (path === '/v1/auth/mobile/step-up/start') return stepUpStart(s, req);
  if (path === '/v1/auth/mobile/step-up') return stepUpExchange(s, req);
  if (path.startsWith('/v1/guarded/')) return guarded(s, req);
  return failWith(404);
}

const STEP_UP_WEB = 'https://app.example.test';

function stepUpStart(s: Server, req: Sent): Response {
  const b = JSON.parse(req.body) as Record<string, unknown>;
  const ticket = base64url(webCrypto.randomBytes(32));
  s.tickets.set(ticket, typeof b.codeChallenge === 'string' ? b.codeChallenge : '');
  return json(200, { url: `${STEP_UP_WEB}/m/step-up#t=${ticket}`, expiresIn: 120 });
}

async function stepUpExchange(s: Server, req: Sent): Promise<Response> {
  const b = JSON.parse(req.body) as Record<string, unknown>;
  const code = typeof b.code === 'string' ? b.code : '';
  const verifier = typeof b.codeVerifier === 'string' ? b.codeVerifier : '';
  const challenge = s.stepCodes.get(code);
  s.stepCodes.delete(code);
  const expected = base64url(await webCrypto.sha256(utf8(verifier)));
  if (challenge === undefined || challenge !== expected) return failWith(400);
  const grant = `grant-${String(s.grants.length + 1)}-${base64url(webCrypto.randomBytes(8))}`;
  s.grants.push(grant);
  return json(200, { grant, expiresIn: 300 });
}

/** A step-up route: only a grant this server issued gets through, and only once per grant. */
function guarded(s: Server, req: Sent): Response {
  const grant = req.headers['x-ap-step-up'];
  if (grant !== undefined && s.grants.includes(grant)) return json(200, { ok: true });
  return json(403, {
    error: {
      code: 'step_up_required',
      message: 'x',
      traceId: '0'.repeat(32),
      details: s.enroll ? [{ path: '', code: 'enroll_factor' }] : [],
    },
  });
}

function record(s: Server, input: string | URL | Request, init?: RequestInit): Sent {
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => {
    headers[k] = v;
  });
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const body = typeof init?.body === 'string' ? init.body : '';
  const req: Sent = { method: init?.method ?? 'GET', url, headers, body };
  s.sent.push(req);
  return req;
}

async function serve(
  s: Server,
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const req = record(s, input, init);
  const path = req.url.slice(s.apiOrigin.length);
  let out: Response | 'down';
  if (path === '/v1/auth/mobile/token') out = await tokenRoute(s, req);
  else if (path === '/v1/auth/mobile/refresh') out = await refreshRoute(s, req, init?.signal);
  else out = await bearerRoute(s, req, path);
  if (out === 'down') throw new TypeError('Network request failed');
  return out;
}

/** Plays /m/pair as the web would: the redirect must be the return link; the code binds the challenge. */
function playPage(s: Server, url: string, returnUrl: string): BrowserResult {
  if (s.pageMode === 'cancel') return { type: 'cancel' };
  if (url.startsWith(`${STEP_UP_WEB}/m/step-up#`)) return playStepUp(s, url, returnUrl);
  const keys = ['redirect_uri', 'code_challenge', 'state', 'device_label'];
  const got = formDecode(url.slice(url.indexOf('#') + 1), keys);
  const redirect = got?.get('redirect_uri');
  if (got === null || redirect !== returnUrl) return { type: 'cancel' };
  const state = s.pageMode === 'wrong_state' ? 'x'.repeat(43) : (got.get('state') ?? '');
  if (s.pageMode === 'decline')
    return { type: 'success', url: `${redirect}#${formEncode({ error: 'access_denied', state })}` };
  const code = base64url(webCrypto.randomBytes(24));
  s.codes.set(code, got.get('code_challenge') ?? '');
  return { type: 'success', url: `${redirect}#${formEncode({ code, state })}` };
}

/** Plays /m/step-up: the ticket binds the app's challenge; approving mints a one-time code. */
function playStepUp(s: Server, url: string, returnUrl: string): BrowserResult {
  const got = formDecode(url.slice(url.indexOf('#') + 1), ['t', 'redirect_uri', 'state']);
  const ticket = got?.get('t') ?? '';
  const challenge = s.tickets.get(ticket);
  if (got === null || got.get('redirect_uri') !== returnUrl || challenge === undefined)
    return { type: 'cancel' };
  s.tickets.delete(ticket);
  const state = s.pageMode === 'wrong_state' ? 'x'.repeat(43) : (got.get('state') ?? '');
  if (s.pageMode === 'decline')
    return {
      type: 'success',
      url: `${returnUrl}#${formEncode({ error: 'access_denied', state })}`,
    };
  const code = base64url(webCrypto.randomBytes(32));
  s.stepCodes.set(code, challenge);
  return { type: 'success', url: `${returnUrl}#${formEncode({ code, state })}` };
}

function newServer(
  apiOrigin: string,
  options: { readonly checkProofs?: boolean; readonly now?: () => number },
): Server {
  return {
    apiOrigin,
    checkProofs: options.checkProofs ?? true,
    now: options.now ?? (() => Date.now()),
    sent: [],
    issued: { access: [], refresh: [] },
    codes: new Map(),
    tickets: new Map(),
    stepCodes: new Map(),
    grants: [],
    enroll: false,
    pairing: null,
    access: null,
    refresh: null,
    previous: null,
    callStatus: null,
    callBody: undefined,
    refreshCount: 0,
    queue: [],
    pending: false,
    pageMode: 'approve',
    n: 0,
  };
}

export function createFakeAuthApi(
  apiOrigin: string,
  options: { readonly checkProofs?: boolean; readonly now?: () => number } = {},
): FakeAuthApi {
  const s = newServer(apiOrigin, options);
  return {
    fetch: (input: string | URL | Request, init?: RequestInit) => serve(s, input, init),
    sent: s.sent,
    issued: s.issued,
    page: (url, returnUrl) => Promise.resolve(playPage(s, url, returnUrl)),
    refreshes: (...answers) => {
      s.queue = answers;
    },
    answerCalls: (status, body) => {
      Object.assign(s, { callStatus: status, callBody: body });
    },
    seed: () => {
      s.pairing = { pid: newPid(), jwk: null };
      return mint(s, s.pairing.pid);
    },
    linkPending: (value) => {
      s.pending = value;
    },
    expireAccess: () => {
      s.access = `expired-${s.n}`;
    },
    revoke: () => {
      Object.assign(s, { pairing: null, access: null, refresh: null });
    },
    refreshCount: () => s.refreshCount,
    pageAnswer: (answer) => {
      s.pageMode = answer;
    },
    grants: s.grants,
    guardedAnswersEnroll: (value) => {
      s.enroll = value;
    },
  };
}
