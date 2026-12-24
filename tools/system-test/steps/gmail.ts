/**
 * T-728 step 7, D8 (docs/design/T-728.md): Gmail is connected through the real OAuth callback and
 * a fixture confirmation email is triaged by the real worker.
 *
 * - Connect: the API builds Google's consent URL (gmail.modify only, PKCE S256, single-use state).
 *   The harness plays the user's consent by handing the state back to the real callback with a
 *   code; the API exchanges it at the fixture token endpoint and reads the fixture profile.
 * - Triage: the mailbox goes to active mode, one confirmation email lands in the fixture inbox,
 *   and the scheduled poll classifies it (rules or the scripted LLM) and labels it.
 *
 * Not here yet: "the email moves the application to acknowledged". Nothing on main links an email
 * to an application or fires `acknowledge` (reported 2026-12-24); that wait is added with the linker.
 */
import type { Pool } from 'pg';
import type { Api } from '../session.js';
import { waitFor } from '../wait.js';

export const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
/** The code the harness hands back as Google's redirect would; the fixture token endpoint takes any. */
export const FIXTURE_AUTH_CODE = 'fixture-authorization-code';

export interface ConsentRequest {
  readonly state: string;
  readonly scope: string;
  readonly codeChallengeMethod: string;
  readonly redirectUri: string;
}

/** Reads the consent URL the API built, and refuses one that asks for more than gmail.modify. */
export function parseConsentUrl(url: string): ConsentRequest {
  const u = new URL(url);
  const q = u.searchParams;
  const out = {
    state: q.get('state') ?? '',
    scope: q.get('scope') ?? '',
    codeChallengeMethod: q.get('code_challenge_method') ?? '',
    redirectUri: q.get('redirect_uri') ?? '',
  };
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(out.state)) throw new Error('consent URL has no usable state');
  const scopes = out.scope.split(' ').filter((s) => s !== '');
  if (scopes.length !== 1 || scopes[0] !== GMAIL_MODIFY_SCOPE)
    throw new Error(`consent URL asks for ${out.scope}, want only gmail.modify`);
  if (out.codeChallengeMethod !== 'S256') throw new Error('consent URL is not PKCE S256');
  if ((q.get('code_challenge') ?? '') === '') throw new Error('consent URL has no code challenge');
  return out;
}

export interface GmailFixture {
  addMessage(input: { from: string; subject: string; text: string }): { id: string };
  labelsOf(id: string): readonly string[];
  readonly grants: { readonly authorizationCode: number; readonly refresh: number };
}

export interface ConnectResult {
  readonly consent: ConsentRequest;
  readonly status: string;
}

export async function connectGmail(api: Api, gmail: GmailFixture): Promise<ConnectResult> {
  const before = gmail.grants.authorizationCode;
  const { url } = await api.inbox.gmail_connect_start({});
  const consent = parseConsentUrl(url);
  const view = await api.inbox.gmail_connect_complete({
    body: { code: FIXTURE_AUTH_CODE, state: consent.state },
  });
  if (gmail.grants.authorizationCode !== before + 1)
    throw new Error('the API did not exchange the code at the fixture token endpoint');
  // The state is single use: a replay of the same callback is refused.
  const replay = await api.inbox
    .gmail_connect_complete({ body: { code: FIXTURE_AUTH_CODE, state: consent.state } })
    .then(
      () => 'accepted',
      () => 'refused',
    );
  if (replay !== 'refused') throw new Error('a replayed Gmail callback state was accepted');
  return { consent, status: view.status };
}

export interface TriageInput {
  readonly api: Api;
  readonly gmail: GmailFixture;
  readonly pool: Pool;
  readonly email: { readonly from: string; readonly subject: string; readonly text: string };
  readonly timeoutMs?: number;
}

export interface TriageResult {
  readonly category: string | null;
  readonly actionTaken: string | null;
  readonly senderDomain: string | null;
  readonly labels: readonly string[];
}

/** Puts the mailbox in active mode, delivers one email and waits for the worker's triage. */
export async function triageEmail(input: TriageInput): Promise<TriageResult> {
  const { api, gmail } = input;
  await api.inbox.gmail_mode_put({ body: { mode: 'active' } });
  const known = new Set((await api.inbox.gmail_activity({ query: {} })).items.map((i) => i.id));
  const added = gmail.addMessage(input.email);
  const item = await waitFor('confirmation email triaged', {
    pool: input.pool,
    timeoutMs: input.timeoutMs ?? 120_000,
    probe: async () => {
      const items = (await api.inbox.gmail_activity({ query: {} })).items.filter(
        (i) => !known.has(i.id),
      );
      const first = items[0];
      if (first === undefined) return { done: false, seen: 'no new activity' };
      return { done: true, seen: `activity ${String(first.category)}`, value: first };
    },
  });
  if (item === undefined) throw new Error('the triage wait returned no item');
  return {
    category: item.category,
    actionTaken: item.actionTaken,
    senderDomain: item.senderDomain,
    labels: gmail.labelsOf(added.id),
  };
}
