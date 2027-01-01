import { describe, expect, it } from 'vitest';
import {
  buildForward,
  buildTextForward,
  displayName,
  replyTo,
  tripHeader,
  encodeValue,
  verifyTrip,
} from './message.js';

const KEY = Buffer.alloc(32, 7);
const base = {
  senderDomain: 'acme.com',
  senderVerified: true,
  markedSpam: false,
  to: 'me@example.org',
  from: 'replies@fwd.mail.test',
  productName: 'Autopilot',
  ourDomains: ['mail.test'],
  messageId: '11111111-1111-4111-8111-111111111111',
  tripKey: KEY,
  now: new Date('2027-01-01T10:00:00Z'),
};
const raw = (head: string, body = 'Hello\r\n'): Uint8Array =>
  Buffer.from(`${head}\r\n\r\n${body}`, 'latin1');
const text = (r: ReturnType<typeof buildForward>): string =>
  r.kind === 'whole' ? r.bytes.toString('latin1') : '';

describe('buildForward (T-1016 section 5)', () => {
  const ok = raw(
    'From: "Ann Lee" <ann@acme.com>\r\nSubject: Interview\r\nMessage-ID: <a1@acme.com>\r\nContent-Type: text/plain; charset=utf-8',
  );
  it('writes its own headers and keeps the body bytes', () => {
    const r = buildForward({ ...base, raw: ok });
    const t = text(r);
    expect(t).toContain('From: Ann Lee (acme.com) via Autopilot <replies@fwd.mail.test>');
    expect(t).toContain('Reply-To: ann@acme.com');
    expect(t).toContain('Auto-Submitted: auto-forwarded');
    expect(t).toContain('X-Auto-Response-Suppress: All');
    expect(t).toContain(`X-Autopilot-Trip: ${tripHeader(KEY, base.messageId)}`);
    expect(t.endsWith('\r\n\r\nHello\r\n')).toBe(true);
  });
  it('never takes over the headers on the list', () => {
    const r = buildForward({
      ...base,
      raw: raw(
        'From: a@acme.com\r\nReturn-Path: <x@evil.test>\r\nSender: s@evil.test\r\nBcc: b@evil.test\r\nReceived: from x\r\nDKIM-Signature: v=1\r\nAuthentication-Results: x\r\nList-Unsubscribe: <http://x>\r\nX-SES-CONFIGURATION-SET: evil\r\nDisposition-Notification-To: d@evil.test\r\nReturn-Receipt-To: r@evil.test\r\nContent-Type: text/plain',
      ),
    });
    const head = text(r).split('\r\n\r\n')[0] ?? '';
    for (const n of [
      'Return-Path',
      'Sender',
      'Bcc',
      'Received',
      'DKIM',
      'Authentication',
      'List-',
      'X-SES',
      'Disposition',
      'Return-Receipt',
    ])
      expect(head).not.toContain(n);
  });
  it('an unverified sender shows no name, spam says so', () => {
    const t = text(buildForward({ ...base, raw: ok, senderVerified: false, markedSpam: true }));
    expect(t).toContain('From: Possible spam: Unverified sender via Autopilot');
    expect(t).not.toContain('Ann');
  });
  it('goes as text when a content header stands twice or holds a control character', () => {
    const twice = raw('From: a@acme.com\r\nContent-Type: text/plain\r\nContent-Type: text/html');
    expect(buildForward({ ...base, raw: twice })).toEqual({ kind: 'text', why: 'content' });
    const none = raw('Subject: x');
    expect(buildForward({ ...base, raw: none })).toEqual({ kind: 'text', why: 'headers' });
  });
  it('a subject cannot start a header of its own', () => {
    const r = buildForward({
      ...base,
      raw: raw('From: a@acme.com\r\nSubject: =?utf-8?B?aGkNCkJjYzogeEB5LnRlc3Q=?='),
    });
    expect(text(r).split('\r\n\r\n')[0]).not.toMatch(/^Bcc:/mu);
  });
  it('Reply-To drops our own domains, in any case and below', () => {
    expect(
      replyTo('A@Mail.test, b@x.mail.test, c@ok.com, d@ok.com, c@ok.com', ['mail.test']),
    ).toEqual(['c@ok.com', 'd@ok.com']);
  });
  it('a name with the product inside is left out', () => {
    expect(displayName('Auto-Pilot Jobs', 'acme.com', 'Autopilot', true)).toBe(
      '(acme.com) via Autopilot',
    );
    expect(displayName('Ann http://x.test a@b', 'acme.com', 'Autopilot', true)).toBe(
      'Ann a b (acme.com) via Autopilot',
    );
  });
  it('encodes non-ASCII in words of at most 75 characters', () => {
    const v = encodeValue('é'.repeat(200));
    for (const w of v.split('\r\n ')) expect(w.length).toBeLessThanOrEqual(75);
  });

  it('the text version has our headers, one base64 text part and a line on top', () => {
    const b = buildTextForward({
      ...base,
      raw: ok,
      text: 'Hello\nthere',
      reason: 'virus',
      receivedAt: new Date('2027-01-01T09:00:00Z'),
    });
    const t = b.toString('latin1');
    const [head, body] = t.split('\r\n\r\n');
    expect(head).toContain('Content-Type: text/plain; charset=utf-8');
    expect(head).toContain('Content-Transfer-Encoding: base64');
    expect(head).toContain('X-Autopilot-Trip:');
    expect(head).toContain('Reply-To: ann@acme.com');
    const text = Buffer.from((body ?? '').replace(/\s/gu, ''), 'base64').toString('utf8');
    expect(text.startsWith('[Autopilot: this came')).toBe(true);
    expect(text).toContain('Hello\r\nthere');
    for (const line of t.split('\r\n')) expect(line.length).toBeLessThanOrEqual(998);
  });

  it('verifyTrip accepts only our own mark, for any key', () => {
    const mark = tripHeader(KEY, base.messageId);
    expect(verifyTrip(KEY, mark)).toBe(base.messageId);
    expect(verifyTrip(Buffer.alloc(32, 8), mark)).toBeNull();
    expect(verifyTrip(KEY, mark.slice(0, -1) + (mark.endsWith('0') ? '1' : '0'))).toBeNull();
    for (const bad of [null, undefined, '', 'v2.x.y', `${mark} `, mark.toUpperCase()])
      expect(verifyTrip(KEY, bad)).toBeNull();
  });
});
