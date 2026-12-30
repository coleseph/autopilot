import { COMPANY_PAGE_REASONS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { COMPANY_PAGE_REASON_TEXT, companyPageStatus } from './view.js';

describe('Company page words (T-951)', () => {
  it('has a plain sentence for every reason the API can give, and never echoes an address', () => {
    for (const reason of COMPANY_PAGE_REASONS) {
      const text = COMPANY_PAGE_REASON_TEXT[reason];
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toMatch(/https?:\/\/\S+\./u);
    }
  });

  it('says where a request stands', () => {
    expect(companyPageStatus({ state: 'pending', reason: null })).toMatch(/Checking/u);
    expect(companyPageStatus({ state: 'added', reason: null })).toMatch(/^Added/u);
    expect(companyPageStatus({ state: 'rejected', reason: 'no_jobs' })).toMatch(/no open jobs/u);
  });
});
