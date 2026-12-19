import { describe, expect, it } from 'vitest';
import { EXPORT_FILE_PURPOSES, exportFileEntryName, exportTempKey } from './export-objects.js';

const U = '0190f000-0000-7000-8000-000000000001';
const E = '0190f000-0000-7000-8000-0000000000e1';
const F = '0190f000-0000-7000-8000-0000000000f1';

describe('export object helpers (T-210 part 6b)', () => {
  it('builds the download copy key only from a UUID nonce', () => {
    expect(exportTempKey(U, E, F)).toBe(`exports-tmp/${U}/${E}/${F}.zip`);
    for (const bad of ['', '../x', F.toUpperCase(), `${F}0`, `${F}/../x`])
      expect(() => exportTempKey(U, E, bad)).toThrow('nonce');
  });

  it('names file entries by id with a zip-safe display name', () => {
    expect(exportFileEntryName(F, 'My Résumé.pdf')).toBe(`files/${F}-My_R_sum_.pdf`);
    expect(exportFileEntryName(F, '../../etc/passwd')).toBe(`files/${F}-passwd`);
    expect(exportFileEntryName(F, 'C:\\Users\\x\\cv.docx')).toBe(`files/${F}-cv.docx`);
    expect(exportFileEntryName(F, '..')).toBe(`files/${F}-file`);
    expect(exportFileEntryName(F, '.hidden')).toBe(`files/${F}-hidden`);
    expect(exportFileEntryName(F, null)).toBe(`files/${F}-file`);
    expect(exportFileEntryName(F, 'a'.repeat(500)).length).toBeLessThanOrEqual(
      `files/${F}-`.length + 120,
    );
  });

  it('never exports traces or earlier exports', () => {
    expect(EXPORT_FILE_PURPOSES).not.toContain('trace');
    expect(EXPORT_FILE_PURPOSES).not.toContain('export');
  });
});
