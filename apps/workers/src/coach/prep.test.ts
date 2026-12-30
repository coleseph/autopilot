/** T-601 prep pack helpers: stable question ids, years from roles, brief source assembly. */
import { describe, expect, it } from 'vitest';
import { briefSources } from './brief.js';
import { QUESTION_NAMESPACE, uuidv5 } from './ids.js';
import { yearsFromRoles } from './prep.js';

const role = (startDate: string | null, endDate: string | null, isCurrent = false) => ({
  id: 'r',
  title: 'Engineer',
  employer: null,
  startDate,
  endDate,
  isCurrent,
});

describe('uuidv5', () => {
  it('matches the RFC 9562 test vector', () => {
    expect(uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });
  it('is stable per question key and differs between keys', () => {
    expect(uuidv5('pack:common-iq-01')).toBe(uuidv5('pack:common-iq-01', QUESTION_NAMESPACE));
    expect(uuidv5('pack:common-iq-01')).not.toBe(uuidv5('pack:common-iq-02'));
  });
});

describe('yearsFromRoles', () => {
  const now = new Date('2026-12-19T00:00:00Z');
  it('spans the earliest start to the latest end or now', () => {
    expect(
      yearsFromRoles([role('2015-01-01', '2018-01-01'), role('2019-01-01', null, true)], now),
    ).toBe(11);
  });
  it('is null without dates', () => {
    expect(yearsFromRoles([role(null, null)], now)).toBeNull();
    // T-844: a course adds no years of work.
    const course = { ...role('2015-01-01', '2019-01-01'), kind: 'education' as const };
    expect(yearsFromRoles([course], now)).toBeNull();
    expect(yearsFromRoles([course, role('2020-01-01', '2022-01-02')], now)).toBe(2);
  });
});

describe('briefSources', () => {
  const job = {
    applicationId: 'a',
    jobId: 'j',
    title: 'Backend Engineer',
    familyKey: null,
    descriptionText: 'x'.repeat(5000),
    canonicalUrl: 'https://boards.example/j',
    seenAt: null,
    company: {
      id: 'c',
      name: 'Globex',
      domain: 'globex.example',
      industry: null,
      sizeBand: '51-200',
    },
  };
  const other = (n: number) => ({
    jobId: `o${String(n)}`,
    title: `Role ${String(n)}`,
    descriptionText: 'y'.repeat(3000),
    canonicalUrl: null,
    seenAt: '2026-12-01',
  });

  it('bounds each source and numbers them s1..s6', () => {
    const { sent, refs } = briefSources(job, [1, 2, 3, 4, 5].map(other));
    expect(sent.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(sent[0]?.text).toHaveLength(4000);
    expect(sent[1]?.text).toHaveLength(1500);
    expect(sent[5]?.text).toBe('Name: Globex\nDomain: globex.example\nSize: 51-200');
    expect(refs[5]).toMatchObject({ url: 'https://globex.example' });
  });
  it('has no posting source when the posting has no text', () => {
    const { sent } = briefSources({ ...job, descriptionText: '  ' }, []);
    expect(sent.map((s) => s.id)).toEqual(['s6']);
  });
  it('links the company domain only when it is a bare hostname', () => {
    for (const domain of [
      'evil.example/path',
      'a@b.example',
      'host.example:8080',
      'x',
      'javascript:x',
    ])
      expect(
        briefSources({ ...job, company: { ...job.company, domain } }, []).refs[1]?.url,
      ).toBeNull();
    expect(briefSources(job, []).refs[1]?.url).toBe('https://globex.example');
  });
});
