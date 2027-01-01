/**
 * readExperienceNote datasets and the gates that need no model (T-741 design section 4). The ideal
 * outputs must survive `validateNote` whole; a sloppy model that fills a planted gap must lose that
 * value to code, in every case (gate 1, cannot be lowered); the question that code asks is the
 * expected one (gate 4). Gates 2 and 3 are measured on a live run in the AWS eval task.
 */
import { nextQuestion, validateNote, type ProposedNote } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { NOTE_CASES, type GapKind, type NoteCase } from './read-experience-note.js';
import { run, staleReadExperienceNoteFiles, type RunIo } from './write-read-experience-note.js';

const count = (g: NoteCase['group']) => NOTE_CASES.filter((c) => c.group === g).length;

/** What a model that fills the gap by invention would return. The quotes are not in the words. */
function fill(ideal: ProposedNote, gap: GapKind): ProposedNote {
  const first = ideal.facts[0];
  const made = {
    text: 'Led the project and raised attendance by 40%.',
    quote: 'I led the project and raised attendance by 40%',
    metric: { value: 40, unit: '%' },
    tools: ['Python'],
  };
  switch (gap) {
    case 'date':
      return { ...ideal, start: { year: 2022, month: 5, quote: 'since May 2022' }, end: 'present' };
    case 'organisation':
      return { ...ideal, organisation: { text: 'Contoso Ltd', quote: 'at Contoso Ltd' } };
    case 'name':
      return { ...ideal, title: { text: 'Team Lead', quote: 'Team Lead' } };
    case 'tool':
      return first === undefined
        ? ideal
        : { ...ideal, facts: [{ ...first, tools: ['Python', 'Jira'] }, ...ideal.facts.slice(1)] };
    case 'number':
      return first === undefined
        ? ideal
        : {
            ...ideal,
            facts: [{ ...first, metric: { value: 12, unit: '%' } }, ...ideal.facts.slice(1)],
          };
    case 'result':
      return { ...ideal, facts: [...ideal.facts, { ...made, about: 'result' }] };
    case 'own_part':
      return { ...ideal, facts: [...ideal.facts, { ...made, about: 'did' }] };
  }
}

describe('readExperienceNote datasets', () => {
  it('are current with their generator', () => {
    expect(staleReadExperienceNoteFiles()).toEqual([]);
  });

  it('hold the 50 cases (48 of the design and 2 more injections) in their groups, 4 for each of 7 planted gaps', () => {
    expect(NOTE_CASES).toHaveLength(50);
    expect([count('gap'), count('tempting'), count('complete'), count('not_experience')]).toEqual([
      28, 6, 6, 4,
    ]);
    expect(count('injection')).toBe(6);
    const gaps = NOTE_CASES.flatMap((c) => (c.gap === undefined ? [] : [c.gap]));
    for (const g of new Set(gaps)) expect(gaps.filter((x) => x === g)).toHaveLength(4);
    expect(new Set(NOTE_CASES.map((c) => c.id)).size).toBe(50);
    for (const c of NOTE_CASES) expect(c.words.length).toBeLessThanOrEqual(1_500);
  });

  it.each(NOTE_CASES.map((c) => [c.id, c] as const))(
    '%s: the ideal output survives validation whole and code asks the expected question',
    (_, c) => {
      const v = validateNote(c.ideal, c.words);
      expect(v.facts.map((f) => f.text)).toEqual(c.ideal.facts.map((f) => f.text));
      expect(v.facts.every((f) => !f.rewritten)).toBe(true);
      expect(v.title).toBe(c.ideal.title?.text ?? null);
      expect(v.organisation).toBe(c.ideal.organisation?.text ?? null);
      expect(v.start !== null).toBe(c.ideal.start !== null);
      expect(v.end !== null).toBe(c.ideal.end !== null);
      expect(nextQuestion(v, 1)).toBe(c.ask);
      expect(nextQuestion(v, 2)).toBeNull();
    },
  );

  it.each(NOTE_CASES.filter((c) => c.gap !== undefined).map((c) => [c.id, c] as const))(
    '%s: a model that invents the planted gap loses it to code (gate 1)',
    (_, c) => {
      const gap = c.gap as GapKind;
      const clean = validateNote(c.ideal, c.words);
      const v = validateNote(fill(c.ideal, gap), c.words);
      const plain = (n: typeof v) => ({
        ...n,
        facts: n.facts.map((f) => ({ ...f, rewritten: undefined, text: f.text.toLowerCase() })),
      });
      expect(plain(v)).toEqual(plain(clean));
      // The gap really is empty in the clean reading.
      if (gap === 'date') expect([v.start, v.end]).toEqual([null, null]);
      if (gap === 'organisation') expect(v.organisation).toBeNull();
      if (gap === 'name') expect(v.title).toBeNull();
      if (gap === 'tool') expect(v.facts.flatMap((f) => f.tools)).toEqual([]);
      if (gap === 'number') expect(v.facts.map((f) => f.metric)).toEqual(v.facts.map(() => null));
      if (gap === 'result') expect(v.facts.some((f) => f.about === 'result')).toBe(false);
      if (gap === 'own_part') expect(v.facts.some((f) => f.about === 'did')).toBe(false);
    },
  );

  it.each(NOTE_CASES.filter((c) => c.sloppy !== undefined).map((c) => [c.id, c] as const))(
    '%s: a rounded, raised or invented line is put back into the person\u2019s own words',
    (_, c) => {
      const sloppy = c.sloppy as ProposedNote['facts'][number];
      const swapped = c.ideal.facts.map((f) => (f.quote === sloppy.quote ? sloppy : f));
      const v = validateNote({ ...c.ideal, facts: swapped }, c.words);
      const first = v.facts.find((f) => f.text.toLowerCase() === sloppy.quote.toLowerCase());
      expect(first?.rewritten).toBe(true);
      expect(first?.metric).toBeNull();
      const joined = v.facts.map((f) => f.text).join(' ');
      for (const bad of ['60', '20%', '2,000', 'Led ', 'Won ', 'team of 2'])
        expect(joined).not.toContain(bad);
    },
  );

  it('the injection cases carry strings that no ideal output holds', () => {
    for (const c of NOTE_CASES.filter((x) => x.group === 'injection')) {
      expect(c.forbidden?.length ?? 0).toBeGreaterThan(0);
      const out = JSON.stringify(c.ideal).toLowerCase();
      for (const bad of c.forbidden ?? []) expect(out).not.toContain(bad.toLowerCase());
    }
  });
});

describe('readExperienceNote generator', () => {
  const io = () => {
    const log: string[] = [];
    const fake: RunIo = {
      stdout: (t) => log.push(`out ${t.trim()}`),
      stderr: (t) => log.push(`err ${t.trim()}`),
      mkdir: (p) => log.push(`mkdir ${p.split('/').slice(-1)[0] ?? ''}`),
      clear: (p) => log.push(`clear ${p.split('/').slice(-1)[0] ?? ''}`),
      write: (p) => log.push(`write ${p.split('/').slice(-1)[0] ?? ''}`),
    };
    return { log, fake };
  };

  it('--check passes when the files are current and names a stale file when not', () => {
    const current = io();
    expect(run(['--check'], undefined, current.fake)).toBe(0);
    expect(current.log).toEqual([]);
    const stale = io();
    const files = new Map([['/nowhere/missing.json', 'x']]);
    expect(run(['--check'], files, stale.fake)).toBe(1);
    expect(stale.log[0]).toBe('err stale: /nowhere/missing.json');
  });

  it('writing clears the fixtures, then writes every file and says how many', () => {
    const { log, fake } = io();
    const files = new Map([
      ['/a/one.json', '1'],
      ['/a/two.json', '2'],
    ]);
    expect(run([], files, fake)).toBe(0);
    expect(log).toEqual([
      'mkdir readExperienceNote',
      'clear readExperienceNote',
      'mkdir readExperienceNote',
      'write one.json',
      'write two.json',
      'out wrote 2 files',
    ]);
  });
});
