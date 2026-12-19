/** The API's resume import enums mirror the schema's CHECK lists (docs/design/T-203.md 2.1, 3.3). */
import { ResumeImportError, ResumeImportStatus } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { RESUME_IMPORT_ERRORS, RESUME_IMPORT_STATUSES } from './schema/experience.js';

describe('resume import enums', () => {
  it('contracts and schema list the same statuses and error codes', () => {
    expect(ResumeImportStatus.options).toEqual([...RESUME_IMPORT_STATUSES]);
    expect(ResumeImportError.options).toEqual([...RESUME_IMPORT_ERRORS]);
  });
});
