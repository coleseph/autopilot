import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { composeBaseResume } from './base.js';
import type { CitableFact, EvidenceKind, SourceRole } from './types.js';

const role = (id: string, kind: EvidenceKind, title = `Entry ${id}`): SourceRole => ({
  id,
  title,
  employer: null,
  startDate: null,
  endDate: null,
  isCurrent: false,
  kind,
});
const fact = (id: string, itemId: string, text: string, kind: EvidenceKind): CitableFact => ({
  id,
  itemId,
  text,
  kind,
  tools: [],
});

describe('T-741 AC 2 (D9): the first resume is put together by code', () => {
  it('prints each confirmed fact as one line with its own id, and no summary', () => {
    const r = composeBaseResume({
      roles: [role('p1', 'project', 'Weather app')],
      facts: [fact('f1', 'p1', 'Built a weather app with a class team.', 'project')],
      skills: [],
    });
    expect(r.report.ok).toBe(true);
    expect(r.doc.summary).toBeNull();
    expect(r.doc.sections).toHaveLength(1);
    expect(r.doc.sections[0]?.bullets).toEqual([
      { text: 'Built a weather app with a class team.', factIds: ['f1'] },
    ]);
    expect(r.leftOut).toEqual([]);
  });

  it('leaves out a line that breaks a rule and lists its fact id, never its text', () => {
    const r = composeBaseResume({
      roles: [role('p1', 'project')],
      facts: [
        fact('f1', 'p1', 'Wrote the scoring page.', 'project'),
        fact('f2', 'p1', 'x'.repeat(401), 'project'),
      ],
      skills: [],
    });
    expect(r.report.ok).toBe(true);
    expect(r.doc.sections[0]?.bullets.map((b) => b.factIds[0])).toEqual(['f1']);
    expect(r.leftOut).toEqual([{ factId: 'f2', code: 'too_long' }]);
  });

  it('lists the lines past the per-entry limit instead of cutting them silently', () => {
    const facts = Array.from({ length: 10 }, (_, i) =>
      fact(`f${String(i)}`, 'p1', `Did thing number ${String(i)} alone.`, 'project'),
    );
    const r = composeBaseResume({ roles: [role('p1', 'project')], facts, skills: [] });
    expect(r.doc.sections[0]?.bullets).toHaveLength(8);
    expect(r.leftOut).toEqual([
      { factId: 'f8', code: 'too_long' },
      { factId: 'f9', code: 'too_long' },
    ]);
    expect(r.report.ok).toBe(true);
  });

  it('skips entries with no confirmed fact and facts of unknown entries', () => {
    const r = composeBaseResume({
      roles: [role('a', 'role'), role('b', 'project')],
      facts: [
        fact('f1', 'b', 'Ran the club table.', 'project'),
        fact('f2', 'zzz', 'Lost.', 'role'),
      ],
      skills: [],
    });
    expect(r.doc.sections.map((s) => s.roleId)).toEqual(['b']);
    expect(r.doc.skills).toEqual([]);
    expect(r.leftOut).toEqual([]);
  });

  it('keeps a line that follows a failing one, in the same entry, and drops an entry whose lines all fail', () => {
    const r = composeBaseResume({
      roles: [role('p1', 'project'), role('p2', 'volunteer')],
      facts: [
        fact('f1', 'p1', 'y'.repeat(401), 'project'),
        fact('f2', 'p1', 'Kept this line.', 'project'),
        fact('f3', 'p2', 'z'.repeat(450), 'volunteer'),
      ],
      skills: [],
    });
    expect(r.doc.sections.map((s) => s.roleId)).toEqual(['p1']);
    expect(r.doc.sections[0]?.bullets.map((b) => b.factIds[0])).toEqual(['f2']);
    expect(r.leftOut).toEqual([
      { factId: 'f1', code: 'too_long' },
      { factId: 'f3', code: 'too_long' },
    ]);
    expect(r.report.ok).toBe(true);
  });

  it('a skill tool of a left-out line is not listed, and facts without a tools list are fine', () => {
    const noTools: CitableFact = { id: 'f1', itemId: 'p1', text: 'Did a thing.', kind: 'project' };
    const r = composeBaseResume({
      roles: [role('p1', 'project')],
      facts: [noTools, { ...fact('f2', 'p1', 'q'.repeat(420), 'project'), tools: ['Rust'] }],
      skills: ['', '  ', 'Go', 'go'],
    });
    expect(r.doc.skills).toEqual(['Go']);
    expect(r.leftOut.map((l) => l.factId)).toEqual(['f2']);
  });

  it('lists the person\u2019s skills and tools named by shown facts, once', () => {
    const r = composeBaseResume({
      roles: [role('p1', 'project')],
      facts: [{ ...fact('f1', 'p1', 'Built it in Python.', 'project'), tools: ['Python'] }],
      skills: ['python', 'Excel'],
    });
    expect(r.doc.skills).toEqual(['python', 'Excel']);
    expect(r.report.ok).toBe(true);
  });

  it('property: every line has exactly one id of a confirmed fact, the report is ok, and a non-job never prints as a job', async () => {
    const kinds = fc.constantFrom<EvidenceKind>('role', 'project', 'education', 'volunteer');
    const words = fc
      .array(
        fc.constantFrom(
          'built',
          'a',
          'small',
          'site',
          'for',
          'the',
          'club',
          'and',
          'wrote',
          'notes',
        ),
        {
          minLength: 2,
          maxLength: 9,
        },
      )
      .map((w) => `${w.join(' ')}.`);
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(kinds, fc.array(words, { maxLength: 4 })), { maxLength: 5 }),
        (entries) => {
          const roles = entries.map(([k], i) => role(`r${String(i)}`, k));
          const facts = entries.flatMap(([k, ts], i) =>
            ts.map((t, j) => fact(`f${String(i)}-${String(j)}`, `r${String(i)}`, t, k)),
          );
          const r = composeBaseResume({ roles, facts, skills: [] });
          expect(r.report.ok).toBe(true);
          const ids = new Set(facts.map((f) => f.id));
          for (const s of r.doc.sections) {
            const want = roles.find((x) => x.id === s.roleId)?.kind;
            expect(s.header.kind).toBe(want);
            for (const b of s.bullets) {
              expect(b.factIds).toHaveLength(1);
              expect(ids.has(b.factIds[0] ?? '')).toBe(true);
            }
          }
        },
      ),
    );
  });
});
