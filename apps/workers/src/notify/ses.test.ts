/** T-717 part 2 unit tests: the SES sender, K_notify derivations and the safety rules (AC 4). */
import { randomBytes, randomUUID } from 'node:crypto';
import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { describe, expect, it } from 'vitest';
import {
  addressHashes,
  currentKey,
  messageIdHash,
  TOKEN_PATTERN,
  tokenHash,
  unsubscribeToken,
  type NotifyKey,
} from './hash.js';
import { KINDS } from './kinds.js';
import { assertBodyClean, UnsafeMessageError } from './safety.js';
import { createSesEmailSender, messageHeaderValue } from './ses.js';
import {
  PermanentSendError,
  SenderUnavailableError,
  guardedEmail,
  type EmailMessage,
} from './senders.js';

const key: NotifyKey = { version: 2, key: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
const old: NotifyKey = { version: 1, key: Uint8Array.from({ length: 32 }, (_, i) => 200 - i) };
const userId = '0192f0b5-7a7d-7e55-9d3b-6f0c7a1b2c3d';
const token = unsubscribeToken(key, userId, 1);
const ORIGIN = 'https://app.autopilot.test';

function setup(fail?: unknown) {
  const commands: SendEmailCommand[] = [];
  const metrics: string[] = [];
  const sender = guardedEmail(
    createSesEmailSender({
      client: {
        send: (c) => {
          commands.push(c);
          return fail === undefined ? Promise.resolve({}) : Promise.reject(fail as Error);
        },
      },
      from: 'Autopilot <notify@autopilot.test>',
      configurationSet: 'autopilot-notify',
      appOrigin: ORIGIN,
      onMetric: (n) => metrics.push(n),
    }),
  );
  return { commands, metrics, sender };
}

const message = (
  over: { -readonly [K in keyof EmailMessage]?: EmailMessage[K] | undefined } = {},
): EmailMessage =>
  ({
    to: 'person@example.test',
    subject: 'An application needs you',
    text: 'One application needs an answer from you.',
    link: `/applications/${randomUUID()}`,
    idempotencyKey: `${randomUUID()}:email`,
    kind: 'needs_you',
    unsubscribeToken: token,
    ...over,
  }) as EmailMessage;

describe('K_notify derivations', () => {
  it('derives a stable 43-character opaque token per user and generation', () => {
    expect(token).toMatch(TOKEN_PATTERN);
    expect(token).toBe(unsubscribeToken(key, userId, 1));
    expect(unsubscribeToken(key, userId, 2)).not.toBe(token);
    expect(unsubscribeToken(key, randomUUID(), 1)).not.toBe(token);
    expect(token).not.toContain(userId);
    expect(token).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('keeps the labels apart: a token, its stored hash and an address hash never coincide', () => {
    const t = Buffer.from(token, 'base64url');
    expect(Buffer.from(tokenHash(key, token)).equals(t)).toBe(false);
    expect(
      Buffer.from(messageIdHash(key, 'x')).equals(
        Buffer.from(addressHashes([key], 'x')[0]?.hash ?? []),
      ),
    ).toBe(false);
  });

  it('normalises the address before hashing: trim and case never change the hash', () => {
    const a = addressHashes([key], 'Person@Example.TEST')[0]?.hash;
    const b = addressHashes([key], '  person@example.test ')[0]?.hash;
    expect(Buffer.from(a ?? []).equals(Buffer.from(b ?? []))).toBe(true);
    expect(
      Buffer.from(addressHashes([key], 'other@example.test')[0]?.hash ?? []).equals(
        Buffer.from(a ?? []),
      ),
    ).toBe(false);
  });

  it('hashes under every retained version, current first, at most eight', () => {
    const many = Array.from({ length: 10 }, (_, v) => ({ version: v + 1, key: randomBytes(32) }));
    const all = addressHashes(many, 'a@b.test');
    expect(all).toHaveLength(8);
    expect(all[0]?.version).toBe(10);
    expect(addressHashes([old, key], 'a@b.test').map((h) => h.version)).toEqual([2, 1]);
    expect(currentKey([old, key]).version).toBe(2);
    expect(() => currentKey([])).toThrow();
  });
});

describe('SES sender', () => {
  it('sends text only with the unsubscribe headers, the configuration set and one enum tag', async () => {
    const { commands, sender } = setup();
    const m = message();
    await sender.send(m);
    const input = commands[0]?.input;
    expect(input?.FromEmailAddress).toBe('Autopilot <notify@autopilot.test>');
    expect(input?.ConfigurationSetName).toBe('autopilot-notify');
    expect(input?.EmailTags).toEqual([{ Name: 'kind', Value: 'needs_you' }]);
    const simple = input?.Content?.Simple;
    expect(simple?.Body?.Html).toBeUndefined();
    expect(simple?.Body?.Text?.Data).toContain(`${ORIGIN}${m.link}`);
    const headers: Record<string, string | undefined> = Object.fromEntries(
      (simple?.Headers ?? []).map((h) => [h.Name ?? '', h.Value]),
    );
    expect(headers['List-Unsubscribe']).toBe(`<${ORIGIN}/u/${token}/one-click?k=needs_you>`);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(headers['X-Autopilot-Msg']).toBe(messageHeaderValue(m.idempotencyKey));
  });

  it('never puts the address, the user id or a key in anything but Destination (AC 4)', async () => {
    const { commands, sender } = setup();
    await sender.send(message());
    const input = commands[0]?.input;
    const { Destination, ...rest } = input ?? {};
    expect(Destination?.ToAddresses).toEqual(['person@example.test']);
    const everythingElse = JSON.stringify(rest);
    expect(everythingElse).not.toContain('person@example.test');
    expect(everythingElse).not.toContain(userId);
    // Header values: no uuid and no address shape; the token is the only opaque string, and it is
    // fixed here so the digit-run tripwire is deterministic.
    for (const h of input?.Content?.Simple?.Headers ?? []) {
      expect(h.Value).not.toMatch(/@/);
      expect(h.Value).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
      // The hash header is opaque hex (a digit run is expected in it); the rest face the tripwire.
      if (h.Name === 'X-Autopilot-Msg') expect(h.Value).toMatch(/^[0-9a-f]{32}$/);
      else expect(() => assertBodyClean(h.Value ?? '')).not.toThrow();
    }
  });

  it('tags only values from the kinds enum', async () => {
    for (const kind of KINDS) {
      const { commands, sender } = setup();
      await sender.send(message({ kind }));
      expect(KINDS as readonly string[]).toContain(commands[0]?.input.EmailTags?.[0]?.Value);
    }
    const { sender } = setup();
    await expect(sender.send(message({ kind: 'anything' }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
  });

  it('refuses a message without a well-formed unsubscribe token, and still runs the tripwires', async () => {
    const { commands, sender } = setup();
    await expect(sender.send(message({ unsubscribeToken: undefined }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
    await expect(sender.send(message({ unsubscribeToken: 'short' }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
    await expect(sender.send(message({ text: 'write to a@b.test' }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
    await expect(sender.send(message({ subject: 'x\r\nBcc: z@z.test' }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
    await expect(sender.send(message({ link: 'https://evil.test/' }))).rejects.toBeInstanceOf(
      UnsafeMessageError,
    );
    expect(commands).toHaveLength(0);
  });

  it('keeps a MessageRejected as permanent, and retries account and setup errors with a metric', async () => {
    const rejected = setup(Object.assign(new Error('no'), { name: 'MessageRejected' }));
    await expect(rejected.sender.send(message())).rejects.toBeInstanceOf(PermanentSendError);
    expect(rejected.metrics).toEqual(['notify.email.rejected']);
    for (const name of [
      'SendingPausedException',
      'AccountSuspendedException',
      'MailFromDomainNotVerifiedException',
      'NotFoundException',
    ]) {
      const { metrics, sender } = setup(Object.assign(new Error('x'), { name }));
      const error = await sender.send(message()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SenderUnavailableError);
      expect(error).not.toBeInstanceOf(PermanentSendError);
      expect(metrics).toEqual(['notify.email.sender_unavailable']);
    }
  });

  it('lets throttling and server errors retry without a metric', async () => {
    const { metrics, sender } = setup(
      Object.assign(new Error('slow'), { name: 'TooManyRequestsException' }),
    );
    const error = await sender.send(message()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentSendError);
    expect(error).not.toBeInstanceOf(SenderUnavailableError);
    expect(metrics).toEqual([]);
  });

  it('only accepts an https origin', () => {
    const client = { send: () => Promise.resolve({}) };
    const make = (appOrigin: string) =>
      createSesEmailSender({ client, from: 'a@b.test', configurationSet: 'c', appOrigin });
    expect(() => make('http://app.example')).toThrow();
    expect(() => make('https://app.example/path')).toThrow();
    expect(() => make('https://app.example/')).not.toThrow();
    expect(() => make('https://user:pw@app.example')).toThrow();
    expect(() => make('https://app.example/?q=1')).toThrow();
    expect(() => make('not a url')).toThrow();
    expect(() => make('http://localhost:3000')).not.toThrow();
  });
});
