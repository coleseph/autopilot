/**
 * Google OAuth and Gmail REST clients over an injected `fetch` (T-504). Workers pass the egress-
 * guarded fetch (T-008). Responses are Zod-parsed; errors never carry response bodies (which can
 * contain mail data) into messages or logs, only the HTTP status.
 */
import * as z from 'zod/v4';
import {
  GMAIL_MODIFY_SCOPE,
  GrantRevokedError,
  HistoryGoneError,
  HistoryPage,
  Label,
  Message,
  Profile,
  TokenResponse,
  WatchResponse,
  type GmailApi,
  type GoogleOAuth,
} from './types.js';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class GoogleHttpError extends Error {
  constructor(
    readonly status: number,
    readonly op: string,
  ) {
    super(`google ${op} failed with HTTP ${String(status)}`);
    this.name = 'GoogleHttpError';
  }
}

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

async function form(fetch: Fetch, url: string, body: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'error',
  });
}

export function createGoogleOAuth(fetch: Fetch, cfg: GoogleOAuthConfig): GoogleOAuth {
  const tokens = async (op: string, body: Record<string, string>) => {
    const res = await form(fetch, TOKEN_URL, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      ...body,
    });
    if (res.status === 400) {
      const err = z.object({ error: z.string() }).safeParse(await res.json().catch(() => ({})));
      if (err.success && err.data.error === 'invalid_grant') throw new GrantRevokedError();
    }
    if (!res.ok) throw new GoogleHttpError(res.status, op);
    return TokenResponse.parse(await res.json());
  };
  return {
    authorizationUrl({ state, codeChallenge, loginHint }) {
      const q = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: GMAIL_MODIFY_SCOPE,
        access_type: 'offline',
        include_granted_scopes: 'true',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      if (loginHint !== undefined) q.set('login_hint', loginHint);
      return `${AUTH_URL}?${q.toString()}`;
    },
    exchangeCode: (code, codeVerifier) =>
      tokens('token.exchange', {
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: cfg.redirectUri,
      }),
    refresh: (refreshToken) =>
      tokens('token.refresh', { grant_type: 'refresh_token', refresh_token: refreshToken }),
    async revoke(token) {
      const res = await form(fetch, REVOKE_URL, { token });
      // 400 means already invalid: the grant is gone either way.
      if (!res.ok && res.status !== 400) throw new GoogleHttpError(res.status, 'revoke');
    },
  };
}

async function gmailCall<T>(
  fetch: Fetch,
  op: string,
  token: string,
  path: string,
  schema: z.ZodType<T> | null,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${GMAIL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    redirect: 'error',
  });
  if (op === 'history.list' && res.status === 404) throw new HistoryGoneError();
  if (res.status === 401) throw new GoogleHttpError(401, op);
  if (!res.ok) throw new GoogleHttpError(res.status, op);
  if (schema === null) return undefined as T;
  return schema.parse(await res.json());
}

function gmailId(v: string): string {
  if (!/^[0-9a-f]{1,32}$/i.test(v)) throw new Error('invalid gmail id');
  return v;
}

export function createGmailApi(fetch: Fetch): GmailApi {
  const call = <T>(
    op: string,
    token: string,
    path: string,
    schema: z.ZodType<T> | null,
    init?: { method?: string; body?: unknown },
  ) => gmailCall(fetch, op, token, path, schema, init);
  const id = gmailId;
  return {
    getProfile: (t) => call('profile', t, '/profile', Profile),
    listHistory: (t, start, page) => {
      const q = new URLSearchParams({
        startHistoryId: start,
        historyTypes: 'messageAdded',
        labelId: 'INBOX',
        maxResults: '100',
      });
      if (page !== undefined) q.set('pageToken', page);
      return call('history.list', t, `/history?${q.toString()}`, HistoryPage);
    },
    getMessage: (t, m) => call('messages.get', t, `/messages/${id(m)}?format=full`, Message),
    modifyLabels: (t, m, change) =>
      call('messages.modify', t, `/messages/${id(m)}/modify`, null, {
        method: 'POST',
        body: { addLabelIds: change.add, removeLabelIds: change.remove },
      }),
    listLabels: async (t) =>
      (await call('labels.list', t, '/labels', z.object({ labels: z.array(Label).default([]) })))
        .labels,
    createLabel: (t, name) =>
      call('labels.create', t, '/labels', Label, {
        method: 'POST',
        body: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
      }),
    watch: (t, topicName) =>
      call('watch', t, '/watch', WatchResponse, {
        method: 'POST',
        body: { topicName, labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE' },
      }),
    stop: (t) => call('stop', t, '/stop', null, { method: 'POST' }),
  };
}
