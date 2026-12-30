/** T-990: the reader mode's rules that need no browser. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DomSnapshot } from '../../packages/ats-core/src/dom/snapshot.js';
import { main } from './cli.js';
import { runReader, type ReaderDeps } from './reader.js';

const snapshot = (controls: DomSnapshot['controls']): DomSnapshot =>
  ({
    url: 'https://jobs.lever.co/acme/1',
    title: 'Apply',
    headings: [],
    controls,
    buttons: [],
    frames: [],
    markers: [],
    challengeMarkers: [],
  }) as unknown as DomSnapshot;

const control = (name: string, label: string, over: object = {}) =>
  ({
    selector: `#${name}`,
    tag: 'input',
    type: 'text',
    name,
    id: name,
    label,
    groupLabel: '',
    optionValue: '',
    options: [],
    required: true,
    maxLength: null,
    autocomplete: '',
    accept: '',
    visible: true,
    invalid: false,
    empty: true,
    formId: 'application-form',
    ...over,
  }) as DomSnapshot['controls'][number];

const deps = (snap: DomSnapshot, asked: string[] = []): ReaderDeps => ({
  page: { open: () => Promise.resolve(snap) },
  policy: { allows: () => true },
  robots: { isAllowed: () => Promise.resolve(true) },
  limiter: { run: (_h, fn) => fn() },
  today: '2026-12-30',
  http: (url) => {
    asked.push(url);
    return Promise.resolve({ status: 404, json: {} });
  },
});

const none = { greenhouse: [], lever: [], ashby: [] };

describe('T-990 reader mode', () => {
  it('T-990 AC 1: no source of the tool calls anything that changes a page', () => {
    const banned =
      /\.(fill|type|press|click|dblclick|check|uncheck|setChecked|selectOption|setInputFiles|dispatchEvent|tap|hover|dragTo)\(|\.submit\(|requestSubmit|typeText|setFile|executeFillPlan|buildFillPlan|submitForm/u;
    for (const f of ['reader.ts', 'browser.ts', 'cli.ts', 'census.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/u.test(l))
        .join('\n');
      expect(src, f).not.toMatch(banned);
    }
  });

  it('T-990 AC 1: a page with a sign-in wall is counted and left unread', async () => {
    const wall = snapshot([control('password', 'Password', { type: 'password' })]);
    const report = await runReader(
      { ...none, lever: ['https://jobs.lever.co/acme/1'] },
      deps(wall),
    );
    expect(report.systems.lever).toMatchObject({ interactiveCheck: 1, forms: 0 });
  });

  it('T-990 AC 3: the report holds labels and kinds, no value, URL or employer', async () => {
    const snap = snapshot([
      control('name', 'Full name'),
      control('q', 'Years of experience', { type: 'range', optionValue: 'secret-value' }),
    ]);
    const report = await runReader(
      { ...none, lever: ['https://jobs.lever.co/acme/1'] },
      deps(snap),
    );
    const text = JSON.stringify(report);
    expect(text).toContain('Years of experience');
    expect(text).not.toMatch(/acme|jobs\.lever|secret-value/u);
  });

  it('T-990 AC 4: a live run is refused without the operator flag', async () => {
    expect(await main(['--read-forms', '--urls', 'x.json', '--out', 'y.json'])).toBe(2);
  });

  it('T-990 AC 4: the runbook gives the command, the sample size and what closes CO-6', () => {
    const runbook = readFileSync(
      new URL('../../docs/runbooks/zero-click-pilot.md', import.meta.url),
      'utf8',
    );
    expect(runbook).toContain('--read-forms');
    expect(runbook).toContain('CO-6');
    expect(runbook).toContain('50 postings per system');
  });
});
