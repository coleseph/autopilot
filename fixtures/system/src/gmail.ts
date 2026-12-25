/**
 * A fake Google token endpoint and a fake Gmail API for one inbox (T-728 D8). It serves exactly
 * what packages/inbox/src/gmail/google-http.ts calls: the token and revoke endpoints, profile,
 * history, messages, labels, watch and stop. Tokens are fixed opaque strings, and every Gmail call
 * must carry the access token this server issued.
 */
import { randomBytes } from 'node:crypto';

export const FIXTURE_ACCESS_TOKEN = 'fixture-access-token-0001';
export const FIXTURE_REFRESH_TOKEN = 'fixture-refresh-token-0001';
const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

export interface FixtureMessageInput {
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  /** Gmail label ids; INBOX and UNREAD by default. */
  readonly labels?: readonly string[];
  /** RFC 5322 Date header; a fixed date by default, so replays are stable. */
  readonly date?: string;
  /**
   * Adds Gmail's own `Authentication-Results: mx.google.com; dmarc=pass` for the From domain, as
   * Gmail does for mail from an ATS that signs its mail. Unauthenticated by default.
   */
  readonly authenticated?: boolean;
}

export interface AddedMessage {
  readonly id: string;
  readonly threadId: string;
  readonly historyId: string;
}

export interface GmailControls {
  /** Adds a message to the inbox with a new history id; the next history poll sees it. */
  addMessage(input: FixtureMessageInput): AddedMessage;
  /** The labels now on a message (the classifier's labelling shows here). */
  labelsOf(id: string): readonly string[];
  /** True once the grant was revoked through the revoke endpoint. */
  readonly revoked: boolean;
  /** Counts of token grants served, to assert the connect and refresh paths ran. */
  readonly grants: { readonly authorizationCode: number; readonly refresh: number };
}

export interface FakeGoogle extends GmailControls {
  handle(req: GoogleRequest): GoogleReply;
}

export interface GoogleRequest {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}
export interface GoogleReply {
  readonly status: number;
  readonly json?: unknown;
}

interface Stored {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  payload: unknown;
  historyId: number;
  /** The RFC 822 message, base64url, served for `format=raw`. */
  raw: string;
}

const SYSTEM_LABELS = ['INBOX', 'UNREAD', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'STARRED', 'IMPORTANT'];
const HEX = /^[0-9a-f]{1,32}$/i;

const noCrlf = (name: string, v: string): string => {
  if (/[\r\n\0]/.test(v)) throw new Error(`${name} must not contain a line break`);
  return v;
};

/** RFC 2047 encoded word for a header value that is not plain ASCII. */
const encodedWord = (v: string): string =>
  /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;

/** A MIME message with CRLF line ends and a base64 body wrapped at 76 characters. */
function rfc822(headers: readonly (readonly [string, string])[], text: string): string {
  const body = Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
  return `${headers.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}\r\n`;
}

export function createFakeGoogle(opts: { address: string }): FakeGoogle {
  const address = noCrlf('address', opts.address);
  const messages = new Map<string, Stored>();
  const labels = new Map<string, string>(SYSTEM_LABELS.map((l) => [l, l]));
  let history = 1000;
  let next = 0x1a2b3c;
  let revoked = false;
  const grants = { authorizationCode: 0, refresh: 0 };
  const watchExpiry = (): string => String(Date.parse('2026-12-31T00:00:00Z') + 7 * 86_400_000);

  const bearerOk = (headers: GoogleRequest['headers']): boolean =>
    !revoked && headers['authorization'] === `Bearer ${FIXTURE_ACCESS_TOKEN}`;

  function token(req: GoogleRequest): GoogleReply {
    if (req.method !== 'POST') return { status: 405 };
    const form = new URLSearchParams(req.body);
    if ((form.get('client_id') ?? '') === '' || (form.get('client_secret') ?? '') === '')
      return { status: 401, json: { error: 'invalid_client' } };
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      if ((form.get('code') ?? '') === '' || (form.get('code_verifier') ?? '') === '')
        return { status: 400, json: { error: 'invalid_request' } };
      if (revoked) return { status: 400, json: { error: 'invalid_grant' } };
      grants.authorizationCode += 1;
      return {
        status: 200,
        json: {
          access_token: FIXTURE_ACCESS_TOKEN,
          refresh_token: FIXTURE_REFRESH_TOKEN,
          expires_in: 3600,
          scope: GMAIL_MODIFY_SCOPE,
          token_type: 'Bearer',
        },
      };
    }
    if (grant === 'refresh_token') {
      if (revoked || form.get('refresh_token') !== FIXTURE_REFRESH_TOKEN)
        return { status: 400, json: { error: 'invalid_grant' } };
      grants.refresh += 1;
      return {
        status: 200,
        json: {
          access_token: FIXTURE_ACCESS_TOKEN,
          expires_in: 3600,
          scope: GMAIL_MODIFY_SCOPE,
          token_type: 'Bearer',
        },
      };
    }
    return { status: 400, json: { error: 'unsupported_grant_type' } };
  }

  const view = (m: Stored, format: string): unknown => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds,
    internalDate: m.internalDate,
    historyId: String(m.historyId),
    ...(format === 'raw' ? { raw: m.raw } : { payload: m.payload }),
  });

  function historyReply(req: GoogleRequest): GoogleReply {
    const start = req.query.get('startHistoryId') ?? '';
    if (!/^[0-9]{1,20}$/.test(start)) return { status: 404, json: { error: { code: 404 } } };
    const size = Math.min(Math.max(Number(req.query.get('maxResults') ?? '100'), 1), 500);
    const offset = Number(req.query.get('pageToken') ?? '0');
    if (!Number.isInteger(offset) || offset < 0) return { status: 400 };
    const added = [...messages.values()]
      .filter((m) => m.historyId > Number(start) && m.labelIds.includes('INBOX'))
      .sort((a, b) => a.historyId - b.historyId);
    const page = added.slice(offset, offset + size);
    return {
      status: 200,
      json: {
        historyId: String(history),
        ...(offset + size < added.length ? { nextPageToken: String(offset + size) } : {}),
        history: page.map((m) => ({
          id: String(m.historyId),
          messagesAdded: [{ message: { id: m.id, threadId: m.threadId, labelIds: m.labelIds } }],
        })),
      },
    };
  }

  /** Lists labels or creates one; any other method on /labels falls through to the 404 below. */
  function labelsReply(req: GoogleRequest): GoogleReply | undefined {
    if (req.method === 'GET')
      return {
        status: 200,
        json: { labels: [...labels].map(([id, name]) => ({ id, name })) },
      };
    if (req.method === 'POST') {
      const body = JSON.parse(req.body || '{}') as { name?: unknown };
      if (typeof body.name !== 'string' || body.name === '' || body.name.length > 200)
        return { status: 400 };
      const existing = [...labels].find(([, n]) => n === body.name);
      if (existing !== undefined) return { status: 409 };
      const id = `Label_${String(labels.size + 1)}`;
      labels.set(id, body.name);
      return { status: 200, json: { id, name: body.name } };
    }
    return undefined;
  }

  function gmail(req: GoogleRequest, path: string): GoogleReply {
    if (!bearerOk(req.headers)) return { status: 401, json: { error: { code: 401 } } };
    if (req.method === 'GET' && path === '/profile')
      return {
        status: 200,
        json: { emailAddress: address, historyId: String(history), messagesTotal: messages.size },
      };
    if (req.method === 'GET' && path === '/history') return historyReply(req);
    const one = /^\/messages\/([^/]+)(\/modify)?$/.exec(path);
    if (one?.[1] !== undefined) {
      const id = one[1];
      const m = HEX.test(id) ? messages.get(id.toLowerCase()) : undefined;
      if (m === undefined) return { status: 404, json: { error: { code: 404 } } };
      const format = req.query.get('format') ?? 'full';
      if (one[2] === undefined)
        return req.method === 'GET' ? { status: 200, json: view(m, format) } : { status: 405 };
      if (req.method !== 'POST') return { status: 405 };
      const body = JSON.parse(req.body || '{}') as {
        addLabelIds?: string[];
        removeLabelIds?: string[];
      };
      const add = (body.addLabelIds ?? []).filter((l) => labels.has(l));
      const remove = new Set(body.removeLabelIds ?? []);
      m.labelIds = [...new Set([...m.labelIds, ...add])].filter((l) => !remove.has(l));
      history += 1;
      return { status: 200, json: view(m, 'full') };
    }
    if (path === '/labels') {
      const reply = labelsReply(req);
      if (reply !== undefined) return reply;
    }
    if (req.method === 'POST' && path === '/watch')
      return { status: 200, json: { historyId: String(history), expiration: watchExpiry() } };
    if (req.method === 'POST' && path === '/stop') return { status: 204 };
    return { status: 404, json: { error: { code: 404 } } };
  }

  return {
    handle(req) {
      if (req.host === 'oauth2.googleapis.com') {
        if (req.path === '/token') return token(req);
        if (req.path === '/revoke' && req.method === 'POST') {
          revoked = true;
          return { status: 200, json: {} };
        }
        return { status: 404 };
      }
      if (req.host === 'www.googleapis.com') {
        // Push verification reads Google's signing keys; the fixture has none to offer.
        return req.path === '/oauth2/v3/certs' && req.method === 'GET'
          ? { status: 200, json: { keys: [] } }
          : { status: 404 };
      }
      if (req.host === 'gmail.googleapis.com' && req.path.startsWith('/gmail/v1/users/me/'))
        return gmail(req, req.path.slice('/gmail/v1/users/me'.length));
      return { status: 404 };
    },
    addMessage(input) {
      const from = noCrlf('from', input.from);
      const subject = noCrlf('subject', input.subject);
      const date = noCrlf('date', input.date ?? 'Thu, 17 Dec 2026 15:04:05 +0000');
      const id = (next++).toString(16).padStart(16, '0');
      const messageId = `<${id}.${randomBytes(4).toString('hex')}@mail.fixture.test>`;
      history += 1;
      const fromDomain = /@([a-z0-9.-]+)>?\s*$/i.exec(from)?.[1] ?? '';
      const auth: [string, string][] =
        input.authenticated === true && fromDomain !== ''
          ? [['Authentication-Results', `mx.google.com; dmarc=pass header.from=${fromDomain}`]]
          : [];
      const headers = [
        ...auth.map(([name, value]) => ({ name, value })),
        { name: 'From', value: from },
        { name: 'To', value: address },
        { name: 'Subject', value: subject },
        { name: 'Date', value: date },
        { name: 'Message-ID', value: messageId },
        { name: 'MIME-Version', value: '1.0' },
        { name: 'Content-Type', value: 'text/plain; charset="UTF-8"' },
      ];
      const data = Buffer.from(input.text, 'utf8').toString('base64url');
      const raw = rfc822(
        [
          ...auth,
          ['From', encodedWord(from)],
          ['To', address],
          ['Subject', encodedWord(subject)],
          ['Date', date],
          ['Message-ID', messageId],
          ['MIME-Version', '1.0'],
          ['Content-Type', 'text/plain; charset="UTF-8"'],
          ['Content-Transfer-Encoding', 'base64'],
        ],
        input.text,
      );
      const stored: Stored = {
        id,
        threadId: id,
        labelIds: [...(input.labels ?? ['INBOX', 'UNREAD'])],
        internalDate: String(Date.parse(date) || Date.parse('2026-12-17T15:04:05Z')),
        historyId: history,
        raw: Buffer.from(raw, 'utf8').toString('base64url'),
        payload: {
          mimeType: 'text/plain',
          headers,
          body: { size: Buffer.byteLength(input.text), data },
        },
      };
      messages.set(id, stored);
      return { id, threadId: id, historyId: String(history) };
    },
    labelsOf(id) {
      return [...(messages.get(id.toLowerCase())?.labelIds ?? [])];
    },
    get revoked() {
      return revoked;
    },
    grants,
  };
}
