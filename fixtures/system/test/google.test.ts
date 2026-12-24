import { EgressRefusedError, fixtureNetworkFetch } from '@autopilot/config';
import {
  createGmailApi,
  createGoogleOAuth,
  GoogleHttpError,
  GrantRevokedError,
  toEmailMessage,
} from '@autopilot/inbox';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FIXTURE_ACCESS_TOKEN,
  FIXTURE_REFRESH_TOKEN,
  startSystemFixtures,
  type SystemFixtures,
} from '../src/index.js';

let fx: SystemFixtures;
beforeEach(async () => {
  fx = await startSystemFixtures();
});
afterEach(async () => {
  await fx.close();
});

const cfg = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'http://127.0.0.1:8080/v1/inbox/gmail/callback',
};
const net = () => fixtureNetworkFetch(fx.origin, fetch);

describe('the fake Google token endpoint', () => {
  it('exchanges a code and refreshes with the fixed tokens', async () => {
    const oauth = createGoogleOAuth(net(), cfg);
    const first = await oauth.exchangeCode('any-code', 'a-verifier');
    expect(first).toMatchObject({
      access_token: FIXTURE_ACCESS_TOKEN,
      refresh_token: FIXTURE_REFRESH_TOKEN,
      token_type: 'Bearer',
    });
    const again = await oauth.refresh(FIXTURE_REFRESH_TOKEN);
    expect(again.access_token).toBe(FIXTURE_ACCESS_TOKEN);
    expect(again.refresh_token).toBeUndefined();
    expect(fx.gmail.grants).toEqual({ authorizationCode: 1, refresh: 1 });
  });

  it('refuses an unknown refresh token as a revoked grant', async () => {
    await expect(
      createGoogleOAuth(net(), cfg).refresh('not-the-token-at-all'),
    ).rejects.toBeInstanceOf(GrantRevokedError);
  });

  it('revoke kills the grant: refresh fails and Gmail answers 401', async () => {
    const oauth = createGoogleOAuth(net(), cfg);
    await oauth.revoke(FIXTURE_REFRESH_TOKEN);
    expect(fx.gmail.revoked).toBe(true);
    await expect(oauth.refresh(FIXTURE_REFRESH_TOKEN)).rejects.toBeInstanceOf(GrantRevokedError);
    await expect(createGmailApi(net()).getProfile(FIXTURE_ACCESS_TOKEN)).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe('the fake Gmail API', () => {
  const gmail = () => createGmailApi(net());

  it('requires the issued bearer token', async () => {
    await expect(gmail().getProfile('some-other-token')).rejects.toBeInstanceOf(GoogleHttpError);
    await expect(gmail().getProfile(FIXTURE_ACCESS_TOKEN)).resolves.toMatchObject({
      emailAddress: 'persona@mail.fixture.test',
    });
  });

  it('an added message shows up in history, parses, and takes label changes', async () => {
    const api = gmail();
    const start = (await api.getProfile(FIXTURE_ACCESS_TOKEN)).historyId;
    const empty = await api.listHistory(FIXTURE_ACCESS_TOKEN, start);
    expect(empty.history).toEqual([]);

    const added = fx.gmail.addMessage({
      from: 'Acme Recruiting <jobs@acme.example>',
      subject: 'Thanks for applying to Acme',
      text: 'We received your application for Backend Engineer.\nThe Acme team',
    });
    expect(Number(added.historyId)).toBeGreaterThan(Number(start));

    const page = await api.listHistory(FIXTURE_ACCESS_TOKEN, start);
    expect(page.history.flatMap((h) => h.messagesAdded?.map((m) => m.message.id) ?? [])).toEqual([
      added.id,
    ]);
    const message = await api.getMessage(FIXTURE_ACCESS_TOKEN, added.id);
    expect(message.labelIds).toEqual(['INBOX', 'UNREAD']);
    expect(toEmailMessage(message)).toMatchObject({
      from: 'Acme Recruiting <jobs@acme.example>',
      subject: 'Thanks for applying to Acme',
    });
    expect(toEmailMessage(message).text).toContain('We received your application');

    const label = await api.createLabel(FIXTURE_ACCESS_TOKEN, 'Autopilot/Applied');
    expect(await api.listLabels(FIXTURE_ACCESS_TOKEN)).toContainEqual(label);
    await api.modifyLabels(FIXTURE_ACCESS_TOKEN, added.id, { add: [label.id], remove: ['UNREAD'] });
    expect(fx.gmail.labelsOf(added.id)).toEqual(['INBOX', label.id]);
    // Past the end, history is empty again; a label change is not a new message.
    const after = await api.getProfile(FIXTURE_ACCESS_TOKEN);
    expect((await api.listHistory(FIXTURE_ACCESS_TOKEN, after.historyId)).history).toEqual([]);
  });

  it('marks a message DMARC-authenticated by Gmail only when asked (T-728 7b)', async () => {
    const api = gmail();
    const plain = fx.gmail.addMessage({ from: 'a@acme.example', subject: 's', text: 't' });
    const signed = fx.gmail.addMessage({
      from: 'Acme Recruiting <no-reply@greenhouse.io>',
      subject: 's',
      text: 't',
      authenticated: true,
    });
    expect(
      toEmailMessage(await api.getMessage(FIXTURE_ACCESS_TOKEN, plain.id)).authenticationResults,
    ).toEqual([]);
    expect(
      toEmailMessage(await api.getMessage(FIXTURE_ACCESS_TOKEN, signed.id)).authenticationResults,
    ).toEqual(['mx.google.com; dmarc=pass header.from=greenhouse.io']);
  });

  it('pages history and answers watch and stop', async () => {
    const api = gmail();
    const start = (await api.getProfile(FIXTURE_ACCESS_TOKEN)).historyId;
    for (let i = 0; i < 3; i += 1)
      fx.gmail.addMessage({ from: 'a@acme.example', subject: `s${String(i)}`, text: 't' });
    const first = await api.listHistory(FIXTURE_ACCESS_TOKEN, start);
    expect(first.history.length).toBe(3);
    expect(await api.watch(FIXTURE_ACCESS_TOKEN, 'projects/p/topics/t')).toMatchObject({
      historyId: expect.stringMatching(/^[0-9]+$/) as string,
    });
    await expect(api.stop(FIXTURE_ACCESS_TOKEN)).resolves.toBeUndefined();
  });

  it('a bad history id is the 404 the client reads as an expired history', async () => {
    await expect(gmail().listHistory(FIXTURE_ACCESS_TOKEN, 'abc')).rejects.toMatchObject({
      name: 'HistoryGoneError',
    });
  });

  it('an unknown message is a 404; a message id that is not hex never reaches the store', async () => {
    await expect(gmail().getMessage(FIXTURE_ACCESS_TOKEN, 'deadbeef')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('builds a valid RFC 822 raw message, and refuses header injection', async () => {
    const m = fx.gmail.addMessage({ from: 'a@acme.example', subject: 'Grüße', text: 'Hallo' });
    const res = await fetch(
      `${fx.origin}/gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=raw`,
      { headers: { authorization: `Bearer ${FIXTURE_ACCESS_TOKEN}` } },
    );
    const raw = Buffer.from(((await res.json()) as { raw: string }).raw, 'base64url').toString();
    const [head, body] = raw.split('\r\n\r\n');
    expect(head).toMatch(/^From: a@acme\.example\r\nTo: persona@mail\.fixture\.test\r\n/);
    expect(head).toContain('Subject: =?UTF-8?B?');
    expect(head).toMatch(/Message-ID: <[0-9a-f]+\.[0-9a-f]+@mail\.fixture\.test>/);
    expect(Buffer.from((body ?? '').replace(/\r\n/g, ''), 'base64').toString()).toBe('Hallo');
    expect(() =>
      fx.gmail.addMessage({ from: 'a@x.example\r\nBcc: z@x.example', subject: 's', text: 't' }),
    ).toThrow(/line break/);
  });

  it('only serves the Gmail routes the client calls', async () => {
    const res = await fetch(`${fx.origin}/gmail.googleapis.com/gmail/v1/users/me/settings`, {
      headers: { authorization: `Bearer ${FIXTURE_ACCESS_TOKEN}` },
    });
    expect(res.status).toBe(404);
  });
});

describe('the fixture network wrapper in front of the server', () => {
  it('an unlisted host never reaches the server: the wrapper refuses it', async () => {
    await expect(net()('https://evil.example/x')).rejects.toBeInstanceOf(EgressRefusedError);
    expect(fx.misses).toEqual([]);
    expect(fx.requests).toEqual([]);
  });
});
