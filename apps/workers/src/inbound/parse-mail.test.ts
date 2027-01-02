/**
 * T-1014 part 3: the child that reads a hostile message has no file, no network, no process, no
 * credential and no time to spare, and nothing it says is believed without a check.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildSandbox } from '../resume/sandbox/build.js';
import { createMailParser, ParserUnavailableError } from './parse-mail.js';

describe('the mail parser child', () => {
  let dir = '';
  let child = '';
  let probe = '';
  let bad = '';
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mail-parse-'));
    const build = (name: string, entry: string) =>
      buildSandbox(join(dir, name), join(import.meta.dirname, entry));
    [child, probe, bad] = await Promise.all([
      build('child', 'parse-child.ts'),
      build('probe', '__tests__/probe-child.ts'),
      build('bad', '__tests__/bad-child.ts'),
    ]);
  }, 60_000);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads a message', async () => {
    const mail = Buffer.from(
      'From: =?utf-8?Q?J=C3=BCrgen?= <jobs@acme.example>\r\nMessage-ID: <1@acme.example>\r\nSubject: Hello\r\n\r\nWe would like to meet you.',
    );
    expect(await createMailParser(child)(mail)).toEqual({
      from: { name: 'Jürgen', address: 'jobs@acme.example' },
      subject: 'Hello',
      messageId: '<1@acme.example>',
      text: 'We would like to meet you.',
      calendar: null,
      cut: false,
    });
  }, 20_000);

  it('T-1014 AC 8: a taken-over parser reaches no file, process, network or credential', async () => {
    vi.stubEnv('T1014_PLANTED', 'secret');
    const out = await createMailParser(probe)(Buffer.from('x'));
    vi.unstubAllEnvs();
    expect(out?.text.split('|')).toEqual([
      'ERR_ACCESS_DENIED',
      'ERR_ACCESS_DENIED',
      'ERR_ACCESS_DENIED',
      'sandbox_network_denied',
      'sandbox_network_denied',
      'sandbox_network_denied',
      'sandbox_network_denied',
      '',
    ]);
  }, 20_000);

  it.each([['spin'], ['flood'], ['heap'], ['other']])(
    'a child that goes wrong (%s) gives no message, and in time',
    async (how) => {
      const start = Date.now();
      expect(await createMailParser(bad, 3_000)(Buffer.from(how))).toBeNull();
      expect(Date.now() - start).toBeLessThan(15_000);
    },
    20_000,
  );

  it('takes the largest message SES accepts, eight at a time', async () => {
    const head = Buffer.from(
      'From: a@acme.example\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\nPlease see the file.\r\n--b\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n',
    );
    const file = Buffer.from(`${randomBytes(57).toString('base64')}\r\n`.repeat(512 * 1024));
    const mail = Buffer.concat([head, file, Buffer.from('--b--\r\n')]);
    expect(mail.length).toBeGreaterThan(40 * 1024 * 1024 - 2_000_000);
    const parse = createMailParser(child);
    const all = await Promise.all(Array.from({ length: 8 }, () => parse(mail)));
    for (const one of all) expect(one?.text.trim()).toBe('Please see the file.');
  }, 60_000);

  it('a child that cannot start is our fault, so the message comes again', async () => {
    const path = process.execPath;
    process.execPath = '/nowhere/node';
    try {
      await expect(createMailParser(child)(Buffer.from('x'))).rejects.toThrow(
        ParserUnavailableError,
      );
    } finally {
      process.execPath = path;
    }
  });
});
