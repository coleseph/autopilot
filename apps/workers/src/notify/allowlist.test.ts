import { describe, expect, it, vi } from 'vitest';
import {
  emailAllowed,
  parseAllowList,
  restrictEmailSender,
  restrictPushTargets,
} from './allowlist.js';
import { MemoryEmailSender, PermanentSendError, type PushTarget } from './senders.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const msg = (to: string) => ({
  to,
  subject: 'Needs you',
  text: 'An application needs you.',
  link: '/applications',
  idempotencyKey: 'k1',
  kind: 'needs_you',
  unsubscribeToken: 'A'.repeat(43),
});
const target: PushTarget = {
  provider: 'webpush',
  endpoint: 'https://fcm.googleapis.com/x',
  p256dh: 'a',
  authSecret: 'b',
};

describe('parseAllowList', () => {
  it('reads addresses, @domains and user ids, lower-cased', () => {
    const l = parseAllowList(' Test@Example.com, @qa.example.org ', USER.toUpperCase());
    expect(l.emails).toEqual(['test@example.com', '@qa.example.org']);
    expect(l.userIds).toEqual([USER]);
  });
  it('is empty when unset, and a typo stops the boot', () => {
    expect(parseAllowList(undefined, undefined)).toEqual({ emails: [], userIds: [] });
    expect(() => parseAllowList('example.com', undefined)).toThrow();
    expect(() => parseAllowList('a@b.co,*', undefined)).toThrow();
    expect(() => parseAllowList(undefined, 'not-a-uuid')).toThrow();
  });
});

describe('emailAllowed', () => {
  const l = parseAllowList('test@example.com,@qa.example.org', undefined);
  it('matches an address or a domain exactly', () => {
    expect(emailAllowed(l, 'TEST@example.com')).toBe(true);
    expect(emailAllowed(l, 'anyone@qa.example.org')).toBe(true);
    expect(emailAllowed(l, 'anyone@evil.qa.example.org')).toBe(false);
    expect(emailAllowed(l, 'anyone@notqa.example.org')).toBe(false);
    expect(emailAllowed(l, 'other@example.com')).toBe(false);
    expect(emailAllowed(l, 'no-at-sign')).toBe(false);
  });
});

describe('restrictEmailSender', () => {
  it('sends to an allow-listed recipient and refuses everyone else without calling SES', async () => {
    const inner = new MemoryEmailSender();
    const metric = vi.fn();
    const sender = restrictEmailSender(
      inner,
      parseAllowList('test@example.com', undefined),
      metric,
    );
    await sender.send(msg('test@example.com'));
    expect(inner.sent).toHaveLength(1);
    await expect(sender.send(msg('real.person@gmail.com'))).rejects.toBeInstanceOf(
      PermanentSendError,
    );
    expect(inner.sent).toHaveLength(1);
    expect(metric).toHaveBeenCalledWith('notify.email.not_allow_listed');
  });
  it('an empty list refuses everyone', async () => {
    const inner = new MemoryEmailSender();
    const sender = restrictEmailSender(inner, parseAllowList(undefined, undefined));
    await expect(sender.send(msg('test@example.com'))).rejects.toBeInstanceOf(PermanentSendError);
    expect(inner.sent).toHaveLength(0);
  });
});

describe('restrictPushTargets', () => {
  it('loads targets only for an allow-listed user, and never touches the loader for others', async () => {
    const inner = vi.fn().mockResolvedValue([target]);
    const metric = vi.fn();
    const load = restrictPushTargets(inner, parseAllowList(undefined, USER), metric);
    expect(await load(USER)).toEqual([target]);
    expect(await load(OTHER)).toEqual([]);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(metric).toHaveBeenCalledWith('notify.push.not_allow_listed');
  });
  it('an empty list loads nothing for anyone', async () => {
    const inner = vi.fn().mockResolvedValue([target]);
    const load = restrictPushTargets(inner, parseAllowList(undefined, undefined));
    expect(await load(USER)).toEqual([]);
    expect(inner).not.toHaveBeenCalled();
  });
});
