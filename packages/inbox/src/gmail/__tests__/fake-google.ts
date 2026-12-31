/**
 * In-memory Google for T-504 tests: an OAuth server and one or more Gmail mailboxes with history,
 * labels and a watch. Never talks to the network.
 */
import {
  GrantRevokedError,
  HistoryGoneError,
  GMAIL_MODIFY_SCOPE,
  type GmailApi,
  type GoogleOAuth,
  type Label,
  type Message,
  type TokenResponse,
} from '../types.js';

export interface MailInput {
  from: string;
  subject: string;
  text: string;
  auth?: 'pass' | 'none';
  /** An inline `text/calendar` part (T-847). */
  calendar?: string;
}

interface Mailbox {
  email: string;
  history: number;
  messages: Map<string, Message>;
  log: { historyId: number; messageId: string }[];
  labels: Label[];
  watching: boolean;
  /** History ids below this are "gone" (HTTP 404). */
  oldest: number;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

export class FakeGoogle {
  readonly mailboxes = new Map<string, Mailbox>();
  /** refresh token -> mailbox email, while the grant is live. */
  readonly grants = new Map<string, string>();
  /** access token -> mailbox email. */
  readonly access = new Map<string, string>();
  readonly revoked: string[] = [];
  readonly calls: string[] = [];
  /** code -> { email, scope, withRefresh } */
  readonly codes = new Map<string, { email: string; scope: string; withRefresh: boolean }>();
  private seq = 0;
  private msgSeq = 0x1000;

  mailbox(email: string): Mailbox {
    let m = this.mailboxes.get(email);
    if (m === undefined) {
      m = {
        email,
        history: 1000,
        messages: new Map(),
        log: [],
        labels: [
          { id: 'INBOX', name: 'INBOX' },
          { id: 'UNREAD', name: 'UNREAD' },
        ],
        watching: false,
        oldest: 0,
      };
      this.mailboxes.set(email, m);
    }
    return m;
  }

  /** A consent code for `email`, as Google would return to the redirect URI. */
  issueCode(email: string, opts: { scope?: string; withRefresh?: boolean } = {}): string {
    const code = `code-${String(++this.seq)}`;
    this.mailbox(email);
    this.codes.set(code, {
      email,
      scope: opts.scope ?? `${GMAIL_MODIFY_SCOPE} openid`,
      withRefresh: opts.withRefresh ?? true,
    });
    return code;
  }

  deliver(email: string, mail: MailInput): string {
    const box = this.mailbox(email);
    const id = (++this.msgSeq).toString(16);
    box.history += 1;
    const domain = /@([^>]+)>?$/.exec(mail.from)?.[1] ?? '';
    const headers = [
      { name: 'From', value: mail.from },
      { name: 'Subject', value: mail.subject },
      ...((mail.auth ?? 'pass') === 'pass'
        ? [
            {
              name: 'Authentication-Results',
              value: `mx.google.com; dmarc=pass header.from=${domain}`,
            },
          ]
        : []),
    ];
    box.messages.set(id, {
      id,
      threadId: id,
      labelIds: ['INBOX', 'UNREAD'],
      internalDate: String(Date.UTC(2026, 11, 1)),
      payload: {
        mimeType: 'multipart/alternative',
        headers,
        parts: [
          { mimeType: 'text/plain', body: { data: b64(mail.text), size: mail.text.length } },
          ...(mail.calendar === undefined
            ? []
            : [
                {
                  mimeType: 'text/calendar',
                  body: { data: b64(mail.calendar), size: mail.calendar.length },
                },
              ]),
        ],
      },
    });
    box.log.push({ historyId: box.history, messageId: id });
    return id;
  }

  private tokenFor(email: string, withRefresh: boolean, scope: string): TokenResponse {
    const access = `access-${String(++this.seq)}-${'x'.repeat(10)}`;
    this.access.set(access, email);
    const out: TokenResponse = {
      access_token: access,
      expires_in: 3600,
      scope,
      token_type: 'Bearer',
    };
    if (withRefresh) {
      const refresh = `refresh-${String(++this.seq)}-${'y'.repeat(10)}`;
      this.grants.set(refresh, email);
      out.refresh_token = refresh;
    }
    return out;
  }

  private box(token: string): Mailbox {
    const email = this.access.get(token);
    if (email === undefined) throw new Error('fake gmail: bad access token');
    return this.mailbox(email);
  }

  oauth(): GoogleOAuth {
    return {
      authorizationUrl: ({ state, codeChallenge }) =>
        `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&code_challenge=${codeChallenge}`,
      exchangeCode: (code) => {
        this.calls.push('exchange');
        const c = this.codes.get(code);
        if (c === undefined) return Promise.reject(new GrantRevokedError());
        this.codes.delete(code);
        return Promise.resolve(this.tokenFor(c.email, c.withRefresh, c.scope));
      },
      refresh: (refresh) => {
        this.calls.push('refresh');
        const email = this.grants.get(refresh);
        if (email === undefined) return Promise.reject(new GrantRevokedError());
        return Promise.resolve(this.tokenFor(email, false, GMAIL_MODIFY_SCOPE));
      },
      revoke: (token) => {
        this.calls.push('revoke');
        this.revoked.push(token);
        this.grants.delete(token);
        this.access.delete(token);
        return Promise.resolve();
      },
    };
  }

  gmail(): GmailApi {
    return {
      getProfile: (t) => {
        const b = this.box(t);
        return Promise.resolve({ emailAddress: b.email, historyId: String(b.history) });
      },
      listHistory: (t, start) => {
        this.calls.push('history');
        const b = this.box(t);
        if (Number(start) < b.oldest) return Promise.reject(new HistoryGoneError());
        const entries = b.log
          .filter((e) => e.historyId > Number(start))
          .map((e) => ({
            messagesAdded: [
              {
                message: {
                  id: e.messageId,
                  labelIds: b.messages.get(e.messageId)?.labelIds ?? [],
                },
              },
            ],
          }));
        return Promise.resolve({ historyId: String(b.history), history: entries });
      },
      getMessage: (t, id) => {
        this.calls.push('get');
        const m = this.box(t).messages.get(id);
        if (m === undefined) return Promise.reject(new Error('fake gmail: no such message'));
        return Promise.resolve(structuredClone(m));
      },
      modifyLabels: (t, id, change) => {
        this.calls.push('modify');
        const m = this.box(t).messages.get(id);
        if (m === undefined) return Promise.reject(new Error('fake gmail: no such message'));
        m.labelIds = [
          ...m.labelIds.filter((l) => !change.remove.includes(l)),
          ...change.add.filter((l) => !m.labelIds.includes(l)),
        ];
        return Promise.resolve();
      },
      listLabels: (t) => Promise.resolve([...this.box(t).labels]),
      createLabel: (t, name) => {
        const b = this.box(t);
        const label = { id: `Label_${String(b.labels.length)}`, name };
        b.labels.push(label);
        return Promise.resolve(label);
      },
      watch: (t) => {
        this.calls.push('watch');
        const b = this.box(t);
        b.watching = true;
        return Promise.resolve({
          historyId: String(b.history),
          expiration: String(Date.now() + 7 * 86_400_000),
        });
      },
      stop: (t) => {
        this.calls.push('stop');
        this.box(t).watching = false;
        return Promise.resolve();
      },
    };
  }

  /** Labels of one message, by name. */
  labelNames(email: string, id: string): string[] {
    const b = this.mailbox(email);
    const m = b.messages.get(id);
    return (m?.labelIds ?? []).map((l) => b.labels.find((x) => x.id === l)?.name ?? l);
  }
}
