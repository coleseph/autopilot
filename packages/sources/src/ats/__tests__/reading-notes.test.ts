/**
 * T-973: the note lint. A reader for one of the further hiring systems exists only with a note
 * that names the terms address and the day it was read and says `read` (AC 1); a system whose
 * note says `not_read` has no code (AC 4).
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BOARD_CONNECTORS } from '../index.js';
import { READING_NOTES, T973_SYSTEMS, readingNoteOf, type ReadingNote } from '../reading-notes.js';

const ATS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = new Date().toISOString().slice(0, 10);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** A reader of `system` is in the code: a file named after it, or a connector registered for it. */
function readerExists(system: string, files = readdirSync(ATS_DIR)): boolean {
  return (
    files.some((f) => f.toLowerCase().startsWith(`${system}.`)) ||
    BOARD_CONNECTORS.some((c) => c.ats === system)
  );
}

/** Why a note does not allow a reader; empty when it does. */
function problems(note: ReadingNote | undefined): string[] {
  if (note === undefined) return ['no note'];
  const out: string[] = [];
  if (note.verdict !== 'read') out.push('the note does not say read');
  for (const [name, url] of [
    ['terms', note.termsUrl],
    ['robots', note.robotsUrl],
  ] as const) {
    let host: string;
    try {
      const u = new URL(url);
      host = u.protocol === 'https:' ? u.hostname : '';
    } catch {
      host = '';
    }
    if (host === '') out.push(`${name} address is not an https address`);
  }
  if (!note.robotsUrl.endsWith('/robots.txt')) out.push('robots address is not a robots.txt');
  for (const [name, day] of [
    ['terms', note.termsReadOn],
    ['robots', note.robotsReadOn],
  ] as const)
    if (!ISO_DATE.test(day) || Number.isNaN(Date.parse(day)) || day > TODAY)
      out.push(`${name} date read is not a past date`);
  if (note.findings.length === 0 || note.reason.trim() === '') out.push('no findings or reason');
  return out;
}

describe('reading notes for further hiring systems (T-973)', () => {
  it('T-973 AC 1: no reader of a further system is in the code without a note that allows it', () => {
    for (const system of T973_SYSTEMS)
      if (readerExists(system)) expect(problems(readingNoteOf(system)), system).toEqual([]);
  });

  it('T-973 AC 1: a reader with no note, a refusing note, or a note without address or date is caught', () => {
    const good: ReadingNote = {
      system: 'personio',
      verdict: 'read',
      termsUrl: 'https://example.com/terms',
      termsReadOn: '2026-12-31',
      termsVersion: null,
      robotsUrl: 'https://jobs.example.com/robots.txt',
      robotsReadOn: '2026-12-31',
      findings: ['The feed is documented for this use.'],
      reason: 'The documentation offers the feed.',
      openQuestion: null,
    };
    expect(problems(good)).toEqual([]);
    expect(problems(undefined)).toEqual(['no note']);
    expect(problems({ ...good, verdict: 'not_read' })).toEqual(['the note does not say read']);
    expect(problems({ ...good, termsUrl: '' })).toEqual(['terms address is not an https address']);
    expect(problems({ ...good, termsUrl: 'http://example.com/terms' })).toHaveLength(1);
    expect(problems({ ...good, robotsUrl: 'https://jobs.example.com/' })).toHaveLength(1);
    expect(problems({ ...good, termsReadOn: '' })).toEqual(['terms date read is not a past date']);
    expect(problems({ ...good, termsReadOn: '2026-13-40' })).toHaveLength(1);
    expect(problems({ ...good, robotsReadOn: '2999-01-01' })).toHaveLength(1);
    expect(problems({ ...good, findings: [] })).toEqual(['no findings or reason']);
    // The check for code looks at file names and at the registry.
    expect(readerExists('workday', ['workday.ts'])).toBe(true);
    expect(readerExists('workday', ['Workday.test.ts'])).toBe(true);
    expect(readerExists('workday', ['workable.ts', 'reading-notes.ts'])).toBe(false);
  });

  it('T-973 AC 4: a system whose note says not to read has a note with its reason and no code', () => {
    const refused = READING_NOTES.filter((n) => n.verdict === 'not_read');
    expect(refused.map((n) => n.system)).toContain('workday');
    for (const note of refused) {
      expect(readerExists(note.system), note.system).toBe(false);
      expect(existsSync(join(ATS_DIR, `${note.system}.ts`)), note.system).toBe(false);
      // The note itself is complete: what was read, when, and what would change the answer.
      expect(problems({ ...note, verdict: 'read' }), note.system).toEqual([]);
      expect(note.openQuestion ?? '', note.system).not.toBe('');
    }
  });

  it('holds one note a system, only for the systems T-973 names', () => {
    const systems = READING_NOTES.map((n) => n.system);
    expect(new Set(systems).size).toBe(systems.length);
    for (const s of systems) expect(T973_SYSTEMS).toContain(s);
  });

  it('finds a note by system name, and none for a system without one', () => {
    for (const note of READING_NOTES) expect(readingNoteOf(note.system)).toBe(note);
    expect(readingNoteOf('not-a-system')).toBeUndefined();
  });
});
