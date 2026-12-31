import { describe, expect, it } from 'vitest';
import { assembleTailoredResume, kindLabel } from './assemble.js';
import { employmentWords } from './employment.js';
import type { SourceRole } from './types.js';

const NAMED = ['Backend Engineer', 'Contoso'];

describe('T-844: words that say someone was employed', () => {
  const WORDS =
    'employed employee employer employers employment job jobs position positions intern interns ' +
    'interned internship internships contractor contracting freelance freelancer freelanced ' +
    'freelancing colleague colleagues coworker coworkers co-worker co-workers boss payroll salary ' +
    'salaried full-time part-time joined professional professionally engineer developer programmer ' +
    'manager analyst administrator consultant specialist technician designer architect scientist ' +
    'assistant associate executive coder tutor teacher staff career tenure workplace hired company ' +
    'client clients customer customers';
  const PHRASES = [
    'worked at',
    'worked in',
    'worked for',
    'worked as',
    'working at',
    'working for',
    'working as',
    'work at',
    'work as',
    'work experience',
    'industry experience',
    'of experience',
    'experience as',
    'years experience',
    'my role',
    'role as',
    'role at',
    'at work',
    'full time',
    'part time',
  ];

  it.each([...WORDS.split(' '), ...PHRASES])('names "%s", unless a cited fact says it', (word) => {
    expect(employmentWords(`Maps ${word} tiles`, 'Maps', [])).toEqual([word]);
    expect(employmentWords(`Maps ${word} tiles`, `Tiles ${word}`, [])).toEqual([]);
  });

  it.each([
    ['For the Backend Engineer, a map', []],
    ['Backend Engineer position: a map', []],
    ['The Backend Engineer position needs a map', []],
    ['I write to Contoso about the Backend Engineer', []],
    ['A map for the Backend Developer', ['developer']],
    ['A map for an engineer', ['engineer']],
    ['My Backend Engineer position', ['engineer', 'position']],
    ['Backend Engineer', ['engineer']],
    ['Backend Engineer at Contoso', ['engineer']],
    ['I wrote to Contoso. Engineer of maps', ['engineer']],
    ['Maps for your customers and my customers', ['customers']],
    ['Maps for your engineer', ['engineer']],
  ])('in a text: %s', (text, words) => {
    expect(employmentWords(text, '', NAMED)).toEqual(words);
  });

  it('takes out a title of one word', () => {
    expect(employmentWords('A map for the Engineer role', '', ['Engineer'])).toEqual([]);
  });

  it.each([
    ['Backend Engineer', []],
    ['Backend Engineer at Contoso', []],
    ['Backend Engineer who builds maps', ['engineer']],
    ['Hello Backend Engineer', ['engineer']],
    ['A map. Backend Engineer', ['engineer']],
  ])('in a subject line: %s', (text, words) => {
    expect(employmentWords(text, '', NAMED, true)).toEqual(words);
  });
});

describe('T-844: the kind of an entry', () => {
  it('is named only when the entry is not a job', () => {
    expect(kindLabel({})).toStrictEqual({});
    expect(kindLabel({ kind: undefined })).toStrictEqual({});
    expect(kindLabel({ kind: 'role' })).toStrictEqual({});
    expect(kindLabel({ kind: 'project' })).toStrictEqual({ kind: 'project' });
  });

  it('stays on the section of a finished document', () => {
    const entry = (id: string, kind: SourceRole['kind']): SourceRole => ({
      ...{ id, title: id, employer: null, startDate: null, endDate: null, isCurrent: false, kind },
    });
    const facts = ['p', 'r'].map((id) => ({ id: `f-${id}`, itemId: id, text: 'Built a map' }));
    const roles = [entry('p', 'project'), entry('r', 'role')];
    const { doc } = assembleTailoredResume(
      { summary: null, sections: [], skills: [] },
      roles.map((role) => ({ role, facts: facts.filter((f) => f.itemId === role.id) })),
      { facts, roles, userSkills: [], postingTerms: [], bannedPhrases: [] },
    );
    expect(doc.sections.map((s) => s.header.kind)).toEqual(['project', undefined]);
    expect(doc.sections[1]?.header).not.toHaveProperty('kind');
  });
});
