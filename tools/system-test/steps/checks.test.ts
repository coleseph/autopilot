import { describe, expect, it } from 'vitest';
import { egressSummary, s3FieldNames, s3LogFindings } from './checks.js';

const logs = (o: Record<string, string[]>) => new Map(Object.entries(o));

describe('egressSummary (T-728 step 9)', () => {
  it('passes when every process reports zero refusals', () => {
    expect(
      egressSummary(
        logs({
          api: ['[egress-guard] refusals=0', '[egress-guard] refusals=0'],
          web: ['x', '[egress-guard] refusals=0'],
        }),
      ),
    ).toEqual({ missing: [], refused: {} });
  });

  it('names a process with no exit line, and sums refusals per process', () => {
    expect(
      egressSummary(
        logs({
          api: ['[egress-guard] refusals=0'],
          general: ['[egress-guard] refusals=2', '[egress-guard] refusals=1'],
          privacy: ['started'],
        }),
      ),
    ).toEqual({ missing: ['privacy'], refused: { general: 3 } });
  });

  it('does not count a refusal line that only mentions the count', () => {
    expect(
      egressSummary(logs({ api: ['log: [egress-guard] refusals=0 expected'] })).missing,
    ).toEqual(['api']);
  });
});

describe('s3LogFindings (T-728 step 9)', () => {
  it('takes the S3 value columns from the register, plus the identity terms', () => {
    const names = s3FieldNames();
    expect(names).toContain('enc_value');
    expect(names).toContain('enc_answers');
    expect(names).toContain('veteran');
    expect(names).not.toContain('trace_file_id');
  });

  it('flags an S3 key with a value, naming only the field', () => {
    const found = s3LogFindings(logs({ api: ['{"msg":"x","gender":"female"}'] }));
    expect(found).toEqual([{ process: 'api', kind: 's3-field', detail: 'gender' }]);
    expect(JSON.stringify(found)).not.toContain('female');
  });

  it('passes a redacted or null S3 key, and an S3 term used as a value', () => {
    expect(
      s3LogFindings(
        logs({
          api: [
            '{"enc_value":"[REDACTED:S2]"}',
            '{"dob":null}',
            '{"intent":"eeo_gender","race":"[SCRUBBED:dob]"}',
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('flags SSN- and birth-date-shaped values', () => {
    expect(
      s3LogFindings(logs({ general: ['ssn 123-45-6789', 'birthdate: 1990-01-02'] })).map(
        (f) => f.kind,
      ),
    ).toEqual(['ssn', 'dob']);
  });
});
