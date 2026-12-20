import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AnswerItem, SelfIdQuestion } from './answers-api.js';
import {
  answerRow,
  chosenLabels,
  failureText,
  FAILURE_TEXT,
  MASK,
  parsePhrases,
  parseSamples,
  selfIdRow,
  sortAnswers,
  validChoices,
} from './answers-view.js';

const question: SelfIdQuestion = {
  intentKey: 'eeo_gender',
  label: 'Gender',
  explanation: 'For reporting.',
  multi: false,
  required: false,
  options: [
    { id: 'woman', label: 'Woman' },
    { id: 'man', label: 'Man' },
    { id: 'decline', label: 'Decline to answer' },
  ],
  answered: true,
};

describe('answers view models (T-722)', () => {
  it('describes an answer by source and confirmation date', () => {
    const a: AnswerItem = {
      intentKey: 'k',
      label: 'Label',
      answerType: 'text',
      value: 'v',
      source: 'pack',
      confirmedAt: '2026-12-01T10:00:00.000Z',
    };
    expect(answerRow(a)).toMatchObject({
      source: 'From the standard pack',
      confirmed: 'Confirmed 2026-12-01',
    });
    expect(answerRow({ ...a, confirmedAt: null }).confirmed).toBe('Not confirmed yet');
  });

  it('lists confirmed answers first, then by label', () => {
    const mk = (label: string, confirmedAt: string | null): AnswerItem => ({
      intentKey: label.toLowerCase(),
      label,
      answerType: 'text',
      value: '',
      source: 'user',
      confirmedAt,
    });
    expect(
      sortAnswers([mk('B', null), mk('C', 'x'), mk('A', null), mk('D', 'x')]).map((a) => a.label),
    ).toEqual(['C', 'D', 'A', 'B']);
  });

  it('T-722: a self-ID row shows a mask or "Not answered", never a stored value', () => {
    const answered = selfIdRow(question);
    expect(answered.shown).toBe(MASK);
    expect(JSON.stringify(answered)).not.toContain('"choice');
    expect(selfIdRow({ ...question, answered: false }).shown).toBe('Not answered');
  });

  it('T-722: revealed ids become labels; ids the question does not offer are dropped', () => {
    expect(chosenLabels(question, ['woman'])).toEqual(['Woman']);
    expect(chosenLabels(question, ['gone', 'decline'])).toEqual(['Decline to answer']);
    expect(chosenLabels(question, ['gone'])).toEqual([]);
  });

  it('T-722: submitted choices are limited to offered options and the question shape', () => {
    expect(validChoices(question, ['man', 'woman'])).toEqual(['man']);
    expect(validChoices(question, ['nope'])).toEqual([]);
    expect(validChoices({ ...question, multi: true }, ['man', 'woman', 'man', 'x'])).toEqual([
      'man',
      'woman',
    ]);
  });

  it('parses banned phrases one per line, trimmed and de-duplicated', () => {
    expect(parsePhrases('  synergy \r\n\nLeverage\nsynergy\nSYNERGY')).toEqual([
      'synergy',
      'Leverage',
    ]);
    expect(parsePhrases('x'.repeat(300))[0]).toHaveLength(200);
    expect(
      parsePhrases(Array.from({ length: 300 }, (_, i) => `p${String(i)}`).join('\n')),
    ).toHaveLength(200);
  });

  it('parses writing samples separated by ---', () => {
    const s = 'a'.repeat(60);
    expect(parseSamples(`${s}\n---\n${s}`)).toEqual({ ok: true, samples: [s, s] });
    expect(parseSamples('short')).toEqual({ ok: false });
    expect(parseSamples(Array(6).fill(s).join('\n---\n'))).toEqual({ ok: false });
  });

  it('maps every failure reason to plain text and unknown ones to the generic message', () => {
    for (const r of Object.keys(FAILURE_TEXT))
      expect(failureText(r)).toBe(FAILURE_TEXT[r as never]);
    expect(failureText('<script>')).toBe(FAILURE_TEXT.unavailable);
    for (const m of Object.values(FAILURE_TEXT)) expect(m).not.toMatch(/[<>&]/);
  });
});

describe('self-ID values stay out of URLs and client storage (T-722 AC 2)', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = [
    'app/(app)/answers/actions.ts',
    'app/(app)/answers/self-id/page.tsx',
    'app/(app)/answers/self-id/[intentKey]/page.tsx',
    'lib/answers-api.ts',
    'lib/answers-view.ts',
  ].map((f) => [f, readFileSync(join(root, f), 'utf8')] as const);

  it('no redirect carries a choice, and nothing writes to browser storage or logs', () => {
    for (const [name, src] of files) {
      expect(src, name).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      expect(src, name).not.toMatch(/console\.(log|info|warn|error|debug)/);
      for (const m of src.matchAll(/redirect\(([^)]*)\)/g)) {
        expect(m[1], `${name}: ${m[0]}`).not.toMatch(/choice|choices|ids\b|labels/);
      }
    }
  });

  it('every self-ID page is a client-free server component', () => {
    for (const [name, src] of files.filter(([n]) => n.endsWith('page.tsx'))) {
      expect(src, name).not.toMatch(/'use client'/);
    }
    expect(readdirSync(join(root, 'app/(app)/answers'))).not.toContain('client.tsx');
  });
});
