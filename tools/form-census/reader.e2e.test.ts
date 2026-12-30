/**
 * T-990: the form reader mode in a real browser over pages of our own, one set per system. It never
 * leaves loopback.
 *
 * AC 2  a missed required question and an unknown field kind are both named
 * AC 3  the report holds counts, field kinds and question labels, never a value
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { createReadOnlyPage } from './browser.js';
import type { CensusPolicy, CensusSystem } from './census.js';
import { runReader } from './reader.js';

const field = (name: string, text: string, extra = 'type="text" required'): string =>
  `<label for="${name}">${text}</label><input id="${name}" name="${name}" ${extra}>`;

const form = (body: string): string =>
  `<!doctype html><title>Apply</title><form id="application-form">${body}<button type="submit">Submit application</button></form>`;

const WHOLE = field('first_name', 'First Name') + field('email', 'Email', 'type="email" required');
/** A required control with no name, and a kind the reader has no family for. */
const ODD =
  WHOLE +
  '<label for="x">Portfolio link</label><input id="x" type="url" required>' +
  '<label for="y">How confident are you</label><input id="y" name="confidence" type="range">';

const q = (name: string, text: string): object => ({
  label: text,
  required: true,
  fields: [{ name, type: 'input_text', values: [] }],
});

const API: Record<string, object> = {
  whole: { id: 1, title: 't', questions: [q('first_name', 'First Name'), q('email', 'Email')] },
  missed: {
    id: 2,
    title: 't',
    questions: [q('first_name', 'First Name'), q('question_9', 'Why this role?')],
  },
};

let server: Server;
let browser: Browser;
let origin = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const api = /\/boards-api\/v1\/boards\/[^/]+\/jobs\/(\d+)$/u.exec(path);
    if (api) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(api[1] === '2' ? API.missed : API.whole));
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(form(path.endsWith('3') ? ODD : WHOLE));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});

const loopbackOnly: CensusPolicy = { allows: (_system, url) => url.hostname === '127.0.0.1' };

describe('T-990 reader mode on fixtures', () => {
  it('T-990 AC 2: a whole form, a missed required question and an unknown kind, per system', async () => {
    const at = (system: CensusSystem, job: number, employer = 'acme') =>
      system === 'greenhouse'
        ? `${origin}/${system}/${employer}/jobs/${String(job)}`
        : `${origin}/${system}/${employer}/00000000-0000-4000-8000-00000000000${String(job)}`;
    const report = await runReader(
      {
        greenhouse: [
          at('greenhouse', 1),
          at('greenhouse', 2),
          at('greenhouse', 3),
          at('greenhouse', 2, 'beta'),
          at('greenhouse', 3, 'beta'),
        ],
        lever: [at('lever', 1), at('lever', 3), at('lever', 3, 'beta')],
        ashby: [at('ashby', 1), at('ashby', 3), at('ashby', 3, 'beta')],
      },
      {
        page: createReadOnlyPage(browser, {
          userAgent: 'AutopilotBot/1.0',
          settleMs: 100,
          policy: loopbackOnly,
        }),
        policy: loopbackOnly,
        robots: { isAllowed: () => Promise.resolve(true) },
        limiter: { run: <T>(_h: string, fn: () => Promise<T>) => fn() },
        today: '2026-12-30',
        dataPolicy: loopbackOnly,
        http: async (url) => {
          const res = await fetch(url);
          return { status: res.status, json: await res.json() };
        },
      },
    );
    const gh = report.systems.greenhouse;
    expect(gh).toMatchObject({ sampled: 5, forms: 5, compared: 5, readWhole: 1 });
    expect(gh.missedRequired['Why this role?']).toBe(2);
    expect(gh.missedRequired['Portfolio link']).toBe(2);
    expect(gh.unknownKinds['input:range']).toBe(2);
    for (const system of ['lever', 'ashby'] as const) {
      expect(report.systems[system]).toMatchObject({ forms: 3, compared: 0, readWhole: 1 });
      expect(report.systems[system].unknownKinds['input:range']).toBe(2);
      expect(report.systems[system].missedRequired['Portfolio link']).toBe(2);
    }
  }, 60_000);
});
