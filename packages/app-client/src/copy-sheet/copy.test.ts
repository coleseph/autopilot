import { describe, expect, it } from 'vitest';
import { COPY_SHEET_COPY, copyLabel, showLabel } from './copy.js';

describe('copy sheet text (T-920)', () => {
  it('T-920 AC 2: names the control after the field and the file after its name', () => {
    expect(copyLabel('Full name')).toBe('Copy Full name');
    expect(showLabel('Veteran status')).toBe('Show Veteran status');
    expect(COPY_SHEET_COPY.upload('resume.pdf')).toBe(
      'Upload your file resume.pdf on the employer’s site.',
    );
  });

  it('T-920 AC 1: says the clipboard clears in two minutes, matching the clear time', () => {
    expect(COPY_SHEET_COPY.copied).toContain('2 minutes');
  });
});
