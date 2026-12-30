/** T-990: the reader mode's rules that need no browser. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DomSnapshot } from '../../packages/ats-core/src/dom/snapshot.js';
import { postingDataPolicy, systemPolicy } from './census.js';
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
  dataPolicy: { allows: () => true },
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

  it('T-990 AC 2: a form the parser cannot read is counted as unread, never as whole', async () => {
    const nameless = { name: '', id: '', label: '', selector: 'div > input' };
    const lost = snapshot([control('x', '', { ...nameless, type: 'range' })]);
    // A field the schema refuses, so the parser throws.
    const broken = snapshot([control('y', 'Y', { selector: '' })]);
    for (const snap of [lost, broken]) {
      const report = await runReader(
        { ...none, lever: ['https://jobs.lever.co/acme/1'] },
        deps(snap),
      );
      expect(report.systems.lever).toMatchObject({ forms: 1, unread: 1, readWhole: 0, noForm: 0 });
      expect(Object.keys(report.systems.lever.unknownKinds)).toHaveLength(1);
    }
  });

  it('T-990 AC 1: posting data is asked for only at a host on the list', async () => {
    const asked: string[] = [];
    const at = 'https://boards.greenhouse.io/acme/jobs/1';
    const report = await runReader(
      { ...none, greenhouse: [at] },
      { ...deps(snapshot([control('first_name', 'First Name')]), asked), dataPolicy: systemPolicy },
    );
    expect(asked).toEqual([]);
    expect(report.systems.greenhouse).toMatchObject({ compared: 0, compareRefused: 1 });
    const ok = (host: string): boolean =>
      postingDataPolicy.allows('greenhouse', new URL(`https://${host}/v1/boards/a`));
    expect([ok('boards-api.greenhouse.io'), ok('evil.example')]).toEqual([true, false]);
  });

  it('T-990 AC 3: a label one employer wrote is counted and not named', async () => {
    const snap = snapshot([
      control('name', 'Full name'),
      control('q', 'Why Acme?', { type: 'range' }),
    ]);
    const withheld: string[] = [];
    const run = (...employers: string[]) =>
      runReader(
        { ...none, lever: employers.map((e) => `https://jobs.lever.co/${e}/1`) },
        { ...deps(snap), withheld: (_s, text) => withheld.push(text) },
      );
    expect((await run('acme', 'acme')).systems.lever.missedRequired).toEqual({
      '(single employer)': 2,
    });
    expect(withheld).toEqual(['Why Acme?']);
    expect((await run('acme', 'beta')).systems.lever.missedRequired).toEqual({ 'Why Acme?': 2 });
  });

  it('T-990 AC 3: the report holds labels and kinds, no value, URL or employer', async () => {
    const snap = snapshot([
      control('name', 'Full name'),
      control('q', 'Years of experience', { type: 'range', optionValue: 'secret-value' }),
    ]);
    const report = await runReader(
      { ...none, lever: ['https://jobs.lever.co/acme/1', 'https://jobs.lever.co/beta/1'] },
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
    expect(runbook).toContain('unread');
    expect(runbook).toContain('`compared` is at least 30');
  });
});
