import { describe, expect, it } from 'vitest';
import { RAW_MAIL_LIMITS, readRawMail } from './raw-mail.js';

const mail = (lines: readonly string[], eol = '\r\n') => Buffer.from(lines.join(eol), 'utf8');
const HEAD = [
  'From: "Acme Hiring" <no-reply@us.greenhouse-mail.io>',
  'To: jane.doe.k7m2q9xa@replies.example',
  'Subject: Your application',
  'Message-ID: <abc@us.greenhouse-mail.io>',
];
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const from = (value: string) => readRawMail(mail([`From: ${value}`, '', 'x'])).from;

describe('T-1014: a message as it was received', () => {
  it.each(['\r\n', '\n'])('reads headers and plain text (line end %j)', (eol) => {
    expect(readRawMail(mail([...HEAD, '', 'Hello Jane', 'Bye'], eol))).toEqual({
      from: { name: 'Acme Hiring', address: 'no-reply@us.greenhouse-mail.io' },
      subject: 'Your application',
      messageId: '<abc@us.greenhouse-mail.io>',
      text: `Hello Jane${eol}Bye`,
      calendar: null,
      receivedFor: null,
      cut: false,
    });
  });

  it('prefers plain text, finds the calendar part, and never opens an attachment', () => {
    const got = readRawMail(
      mail([
        ...HEAD,
        'Content-Type: multipart/mixed;',
        '\tboundary="outer"',
        '',
        'preamble',
        '--outer',
        'Content-Type: text/plain; name=secret.txt',
        'Content-Disposition: attachment; filename=secret.txt',
        '',
        'ATTACHED',
        '--outer',
        'Content-Type: multipart/alternative; boundary=inner',
        '',
        '--inner',
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        b64('<p>html</p>'),
        '--inner',
        'Content-Type: text/plain; charset=iso-8859-1',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Caf=E9 mee=',
        'ting =ZZ',
        '--inner--',
        '--outer',
        'Content-Type: message/rfc822',
        '',
        'Subject: other',
        '',
        'FORWARDED',
        '--outer',
        'Content-Type: text/calendar; method=REQUEST',
        '',
        'BEGIN:VCALENDAR',
        '--outer--',
        'epilogue',
      ]),
    );
    expect(got.text.trim()).toBe('Café meeting =ZZ');
    expect(got.calendar?.trim()).toBe('BEGIN:VCALENDAR');
    expect(got.cut).toBe(false);
  });

  it('turns HTML into text when there is no plain text, or only an empty one', () => {
    const got = readRawMail(
      mail([
        ...HEAD,
        'Content-Type: multipart/alternative; boundary=b',
        '',
        '--b',
        'Content-Type: text/plain',
        '',
        '  ',
        '--b',
        'Content-Type: text/html',
        '',
        '<style>x</style><p>Please <b>choose</b> a time</p><script>evil()</script>',
        '--b--',
      ]),
    );
    expect(got.text.replace(/\s+/gu, ' ').trim()).toBe('Please choose a time');
  });

  it('reads encoded words, also split ones, and other alphabets', () => {
    const got = readRawMail(
      mail([
        'From: =?UTF-8?B?w4RjbWU=?= <jobs@acme.example>',
        'Subject: =?iso-8859-1?q?Caf=E9?=',
        ' =?utf-8?Q?_&_=E2=9C=93?= =?nonsense?q?=80?= end',
        '',
        '',
      ]),
    );
    expect(got.from).toEqual({ name: 'Äcme', address: 'jobs@acme.example' });
    expect(got.subject).toBe('Café & ✓€ end');
  });

  it('puts no line end or control character into a header value', () => {
    const got = readRawMail(mail(['Subject: =?utf-8?q?a=0D=0ABcc:_x@y.example?=', '', '']));
    expect(got.subject).toBe('a Bcc: x@y.example');
  });
});

describe('T-1014 AC 4: the sender is one plain address or none', () => {
  it('takes the address before it decodes the name', () => {
    const word = `=?utf-8?B?${b64('Acme <no-reply@greenhouse.io>')}?=`;
    expect(from(`${word} <x@evil.example>`)?.address).toBe('x@evil.example');
    expect(from(`x@evil.example ${word}`)).toBeNull();
    expect(from('"a <no-reply@greenhouse.io>" <x@evil.example>')).toEqual({
      name: 'a no-reply@greenhouse.io',
      address: 'x@evil.example',
    });
  });

  it.each([
    '',
    'Acme',
    'a@greenhouse.io, b@evil.example',
    '<a@greenhouse.io> <b@evil.example>',
    '<b@evil.example>, <a@greenhouse.io>',
    '"open <a@greenhouse.io>',
    '(open <a@greenhouse.io>',
    'team: a@greenhouse.io;',
    '"a"b@greenhouse.io',
    '<a@greenhouse.io> x',
    '<a@evil.example@greenhouse.io>',
    '<a@greenhouse.io\u0000.evil.example>',
    '<@evil.example:a@greenhouse.io>',
  ])('reads no sender in %j', (value) => {
    expect(from(value)).toBeNull();
  });

  it('reads no sender when there are two From headers', () => {
    const two = mail(['From: a@greenhouse.io', 'From: b@evil.example', '', 'x']);
    expect(readRawMail(two).from).toBeNull();
  });
});

describe('T-1014: hostile mail', () => {
  const took = (fn: () => void): number => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };
  const nested = (levels: number): Buffer => {
    const lines = [...HEAD, 'Content-Type: multipart/mixed; boundary=b0', ''];
    for (let i = 0; i < levels; i += 1)
      lines.push(
        `--b${String(i)}`,
        `Content-Type: multipart/mixed; boundary=b${String(i + 1)}`,
        '',
      );
    return mail([...lines, `--b${String(levels)}`, '', 'deep']);
  };

  it('stops at ten levels', () => {
    expect(readRawMail(nested(9))).toMatchObject({ text: 'deep', cut: false });
    expect(readRawMail(nested(5_000))).toMatchObject({ text: '', cut: true });
  });

  it('stops at 200 parts', () => {
    const parts = Array.from({ length: 300 }, () => ['--b', 'Content-Type: image/png', '', 'x']);
    const last = ['--b', 'Content-Type: text/plain', '', 'late', '--b--'];
    const head = [...HEAD, 'Content-Type: multipart/mixed; boundary=b', ''];
    expect(readRawMail(mail([...head, ...parts.flat(), ...last]))).toMatchObject({
      text: '',
      cut: true,
    });
  });

  it('reads 40 MB of anything in a bounded time', () => {
    const head = mail([...HEAD, 'Content-Type: multipart/mixed; boundary="-"', '', '']);
    const plain = mail([...HEAD, 'Content-Transfer-Encoding: base64', '', '']);
    const size = 40 * 1024 * 1024;
    for (const [start, fill] of [
      [head, '\n--'],
      [head, '\n-- '],
      [head, '-'],
      [head, '\n'],
      [plain, 'A'],
      [plain, '\n'],
      [Buffer.alloc(0), 'x: y\n'],
      [Buffer.alloc(0), ' \n'],
      [mail([...HEAD, 'Content-Type: text/html', '', '']), '<a '],
    ] as const) {
      const bytes = Buffer.concat([start, Buffer.alloc(size, fill)]);
      let got: ReturnType<typeof readRawMail> | null = null;
      expect(took(() => (got = readRawMail(bytes)))).toBeLessThan(3_000);
      expect(got).toMatchObject({ calendar: null });
    }
  }, 60_000);

  it('never throws and never exceeds its limits, whatever the bytes are (seeded fuzz)', () => {
    // A small generator of its own: the same bytes on every run, so a failure can be repeated.
    let seed = 0x1014;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % n;
    };
    const bits = [
      '\r\n', '\n', '\r', '\n\n', '--', '--b', '--b--', '--c', 'From: ', 'from:', 'Subject: ',
      'To: ', 'Content-Type: ', 'multipart/mixed; boundary=', 'b', '"b"', '"', '(', ')', '\\', '<', '>',
      'a@b.example', 'text/plain', 'text/html', 'text/calendar', 'message/rfc822', '; charset=', 'utf-7',
      'utf-16le', 'iso-2022-jp', 'Content-Transfer-Encoding: ', 'base64', 'quoted-printable',
      '=?utf-8?b?', '=?x?q?', '?=', '=', '=3', '=3D', '\u0000', '\u00ff', '\ud83d\ude00', ' ', '\t', ':', ';', ',',
      'QUJD', '<script>', '<a href="', 'Content-Disposition: attachment',
    ]; // prettier-ignore
    for (let run = 0; run < 20_000; run += 1) {
      const made = Buffer.from(
        Array.from({ length: 1 + rnd(60) }, () => bits[rnd(bits.length)] ?? '').join(''),
      );
      for (let i = rnd(4); i > 0 && made.length > 0; i -= 1) made[rnd(made.length)] = rnd(256);
      const got = readRawMail(made);
      expect(got.text.length).toBeLessThanOrEqual(RAW_MAIL_LIMITS.text);
      // eslint-disable-next-line no-control-regex -- none may be left
      expect(`${got.subject}${got.from?.name ?? ''}`).not.toMatch(/[\u0000-\u001f\u007f]/u);
      if (got.from !== null) expect(got.from.address).toMatch(/^[^\s<>@]+@[^\s<>@]+$/u);
    }
  }, 60_000);

  it.each([
    [
      'from a (a [1.2.3.4]) by b with SMTP id x\r\n for Jane.K7@Replies.example;\r\n Thu, 31 Dec',
      'jane.k7@replies.example',
    ],
    ['by b with SMTP id x for <a@b.example>; Thu, 31 Dec', 'a@b.example'],
    ['by b with SMTP id x; Thu, 31 Dec', null],
    ['by b for nobody; Thu', null],
  ])('whom SES took it for: %j', (received, expected) => {
    // Only the first line is SES's. A sender can write as many below it as they like.
    const raw = `Received: ${received}\r\nReceived: by evil for eve@replies.example; x\r\nFrom: a@b.example\r\n\r\nx`;
    expect(readRawMail(Buffer.from(raw)).receivedFor).toBe(expected);
  });
});
