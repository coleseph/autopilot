import { describe, expect, it } from 'vitest';
import {
  importErrorText,
  importSummary,
  isInProgress,
  progressSteps,
  resumeType,
} from './resume-import-view.js';

describe('resume import view (T-721)', () => {
  it('marks the steps done, current and to do in order', () => {
    expect(progressSteps('parsing').map((s) => s.state)).toEqual([
      'done',
      'done',
      'current',
      'todo',
      'todo',
    ]);
    expect(progressSteps('done').every((s) => s.state === 'done')).toBe(true);
    expect(progressSteps('failed')).toEqual([]);
  });

  it('knows which statuses are still running', () => {
    for (const s of ['queued', 'extracting', 'parsing', 'merging'] as const)
      expect(isInProgress(s)).toBe(true);
    for (const s of ['review', 'done', 'failed'] as const) expect(isInProgress(s)).toBe(false);
  });

  it('explains every closed error code in plain words, and anything else safely', () => {
    expect(importErrorText('encrypted_pdf')).toMatch(/password/);
    expect(importErrorText('budget_exceeded')).toMatch(/limit/);
    expect(importErrorText('something_new')).toBe('The import failed. Nothing was added.');
    expect(importErrorText(null)).toBe('The import failed. Nothing was added.');
  });

  it('summarises from counts only', () => {
    expect(
      importSummary({ status: 'review', nameCheck: 'match', stats: { new: 2, merged: 1 } }),
    ).toEqual(['2 new facts added, 1 matched facts you already had.']);
    expect(importSummary({ status: 'review', nameCheck: null, stats: { new: 1 } })).toEqual([
      '1 new fact added.',
    ]);
    expect(
      importSummary({
        status: 'done',
        nameCheck: null,
        stats: { duplicate_of: '018f0000-0000-7000-8000-0000000000a1' },
      }),
    ).toEqual(['This resume was already imported, so nothing new was added.']);
    expect(
      importSummary({
        status: 'review',
        nameCheck: 'mismatch',
        stats: { new: 0, facts_dropped: 2 },
      }),
    ).toEqual([
      '0 new facts added.',
      '2 lines were left out because we could not tie them to your resume.',
      'The name on this resume does not match your account name. Check it is yours.',
    ]);
  });

  it('takes only the resume types the API policy takes', () => {
    expect(resumeType('CV.PDF')?.contentType).toBe('application/pdf');
    expect(resumeType('cv.docx')?.ext).toBe('docx');
    expect(resumeType('cv.txt')).toBeNull();
    expect(resumeType('cv')).toBeNull();
  });
});
