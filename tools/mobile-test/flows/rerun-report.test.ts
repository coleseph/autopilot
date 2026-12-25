/** T-908 criterion 5: a rerun is reported as a flake, and a first attempt prints nothing. */
import { describe, expect, it } from 'vitest';
import { isRerun, rerunAnnotation, rerunSummary } from './rerun-report.js';

describe('rerun report', () => {
  it('says nothing on the first attempt', () => {
    expect(isRerun(1)).toBe(false);
    expect(rerunAnnotation({ job: 'android', attempt: 1 })).toBeNull();
    expect(rerunSummary({ job: 'android', attempt: 1 })).toBeNull();
  });

  it('warns on a rerun and lists what failed before', () => {
    expect(rerunAnnotation({ job: 'android', attempt: 2 })).toBe(
      '::warning title=Rerun of android::attempt 2. A pass on rerun is a flake to fix, not a pass.',
    );
    const s = rerunSummary({
      job: 'android',
      attempt: 3,
      earlierFailures: ['home.yaml', 'insights.yaml'],
    });
    expect(s).toContain('attempt 3');
    expect(s).toContain('- home.yaml');
    expect(s).toContain('- insights.yaml');
  });

  it('ignores a nonsense attempt number', () => {
    expect(isRerun(Number.NaN)).toBe(false);
    expect(isRerun(1.5)).toBe(false);
  });
});
