import { describe, expect, it } from 'vitest';
import { employerVerdict, type EmployerAnswerFact } from './employer.js';

const never = (name: string, companyId: string | null = null): EmployerAnswerFact => ({
  kind: 'employer',
  answer: 'never',
  nameKey: name,
  companyId,
});
const usual = (name: string): EmployerAnswerFact => ({
  kind: 'employer',
  answer: 'usual',
  nameKey: name,
  companyId: null,
});
const left = (name: string): EmployerAnswerFact => ({ ...usual(name), answer: 'left' });
const none: EmployerAnswerFact = { kind: 'none', answer: null, nameKey: null, companyId: null };
const job = (names: string[], ids: string[] = []) => ({ companyIds: ids, companyNames: names });

describe('employerVerdict (T-998)', () => {
  it('T-998 AC 4: nothing stored is unanswered, never read as no', () => {
    expect(employerVerdict([], job(['Acme']))).toBe('unanswered');
    expect(employerVerdict([], job([]))).toBe('unanswered');
  });

  it('T-998 AC 4: someone with no employer, who has left, or who applies as usual is clear', () => {
    expect(employerVerdict([none], job(['Acme']))).toBe('clear');
    expect(employerVerdict([left('acme')], job(['Acme']))).toBe('clear');
    expect(employerVerdict([usual('acme')], job(['Acme Inc.']))).toBe('clear');
  });

  it('T-998 AC 3: a company is matched by id first, then by its folded name', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(employerVerdict([never('x', id)], job(['Other'], [id]))).toBe('never');
    expect(employerVerdict([never('acme')], job(['ACME, Inc.']))).toBe('never');
    expect(employerVerdict([never('acme')], job(['Globex', 'Acme Corporation']))).toBe('never');
    expect(employerVerdict([never('acme')], job(['Globex']))).toBe('clear');
  });

  it('T-998 AC 3: a name that only partly matches holds and asks, and an exact match still wins', () => {
    expect(employerVerdict([never('acme')], job(['Acme Cloud']))).toBe('uncertain');
    expect(employerVerdict([never('acme cloud')], job(['Acme']))).toBe('uncertain');
    expect(employerVerdict([never('acme'), never('acme cloud')], job(['Acme Cloud']))).toBe(
      'never',
    );
    // Not a word boundary: "acmeco" is another company.
    expect(employerVerdict([never('acme')], job(['Acmeco']))).toBe('clear');
    expect(employerVerdict([usual('acme')], job([]))).toBe('clear');
  });

  it('T-998 AC 3: a job with no company id and no name holds against a stored never', () => {
    expect(employerVerdict([never('acme')], job([]))).toBe('uncertain');
    expect(employerVerdict([never('acme')], job([], ['some-id']))).toBe('clear');
    expect(employerVerdict([none, left('acme')], job([]))).toBe('clear');
    // A name that folds to nothing is no name at all.
    expect(employerVerdict([never('acme')], job(['!!!']))).toBe('uncertain');
    expect(employerVerdict([never('acme')], job(['!!!', 'Globex']))).toBe('clear');
    // The id alone is enough, and a never answer with no name still matches by its id.
    expect(employerVerdict([never('', 'c1')], job([], ['c1']))).toBe('never');
    expect(employerVerdict([never('', 'c1')], job(['Globex'], ['c2']))).toBe('clear');
    // Only a leading "the" is dropped, and "the" alone stays a name.
    expect(employerVerdict([never('the')], job(['The']))).toBe('never');
    expect(employerVerdict([never('acme')], job(['Acme The']))).toBe('uncertain');
  });

  it('T-998 AC 3: the words of one name inside the other, in order, hold and ask', () => {
    expect(employerVerdict([never('disney')], job(['The Walt Disney Company']))).toBe('uncertain');
    expect(employerVerdict([never('chase')], job(['JPMorgan Chase']))).toBe('uncertain');
    expect(employerVerdict([never('jpmorgan chase')], job(['Chase']))).toBe('uncertain');
    expect(employerVerdict([never('walt disney')], job(['Disney Walt']))).toBe('clear');
    expect(employerVerdict([never('the acme')], job(['Acme Corporation']))).toBe('never');
    expect(employerVerdict([never('acme')], job(['The Acme Company']))).toBe('never');
  });

  it('with two employers named, neither gets an automatic application', () => {
    const rows = [never('acme'), never('globex')];
    expect(employerVerdict(rows, job(['Acme']))).toBe('never');
    expect(employerVerdict(rows, job(['Globex Ltd']))).toBe('never');
    expect(employerVerdict(rows, job(['Initech']))).toBe('clear');
  });

  it('the verdict is one word and carries no name', () => {
    const v = employerVerdict([never('secretco')], job(['SecretCo']));
    expect(v).toBe('never');
    expect(JSON.stringify(v)).not.toContain('secretco');
  });
});
