/** T-510: evidence tests for the ASVS V5.4 file-name requirements (T-109). */
import { describe, expect, it } from 'vitest';
import { contentDispositionAttachment } from '../src/files/content-disposition';
import { safeFilename } from '../src/files/service';

describe('served file names (ASVS V5.4)', () => {
  it('T-510: test for ASVS V5.4.1 a user-submitted name is reduced to a safe base name before it is stored', () => {
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename('C:\\Users\\me\\cv.pdf')).toBe('cv.pdf');
    expect(safeFilename('a"b\r\nSet-Cookie: x=1.pdf')).toBe('abSet-Cookie: x=1.pdf');
    expect(safeFilename('\u0000\u001f')).toBe('file');
    expect(safeFilename('x'.repeat(500))).toHaveLength(200);
  });

  it('T-510: test for ASVS V5.4.2 the name in Content-Disposition is RFC 6266 and 8187 encoded', () => {
    const hostile = `a"b;c\\d'e(f)g*h\r\nX-Evil: 1 é.pdf`;
    const header = contentDispositionAttachment(hostile);
    expect(header.startsWith('attachment; ')).toBe(true);
    // One header line, no raw quote, backslash, semicolon or control character inside the values.
    expect(header).not.toMatch(/[\r\n]/);
    const [, quoted, extValue] = /filename="([^"]*)"; filename\*=UTF-8''(.*)$/.exec(header) ?? [];
    expect(quoted).toBeDefined();
    expect(quoted).not.toMatch(/["\\;\r\n%]|[^\x20-\x7e]/);
    // The ext-value only has RFC 8187 attr-chars, so `'()*` are percent-encoded.
    expect(extValue).toMatch(/^[A-Za-z0-9!#$&+.^_`|~%-]+$/);
    expect(decodeURIComponent(extValue ?? '')).toBe(hostile);
  });
});
