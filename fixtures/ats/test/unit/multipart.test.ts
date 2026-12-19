import { describe, expect, it } from 'vitest';
import { parseBody, parseMultipart } from '../../src/multipart.js';

function multipart(
  parts: Array<{ name: string; value: string; filename?: string }>,
  boundary = 'BOUND',
) {
  const chunks = parts.map((p) => {
    const disp = `Content-Disposition: form-data; name="${p.name}"${p.filename !== undefined ? `; filename="${p.filename}"` : ''}`;
    const type = p.filename !== undefined ? '\r\nContent-Type: application/pdf' : '';
    return `--${boundary}\r\n${disp}${type}\r\n\r\n${p.value}\r\n`;
  });
  return Buffer.from(`${chunks.join('')}--${boundary}--\r\n`);
}

describe('multipart', () => {
  it('parses fields, repeated fields and hashes files without storing bytes', () => {
    const body = multipart([
      { name: 'a', value: '1' },
      { name: 'b', value: 'x' },
      { name: 'b', value: 'y' },
      { name: 'resume', value: 'PDFDATA', filename: 'cv.pdf' },
    ]);
    const r = parseMultipart(body, 'multipart/form-data; boundary=BOUND');
    expect(r.fields).toEqual({ a: '1', b: ['x', 'y'] });
    expect(r.files['resume']).toMatchObject({
      filename: 'cv.pdf',
      size: 7,
      contentType: 'application/pdf',
    });
    expect(r.files['resume']?.sha256).toHaveLength(64);
  });

  it('treats an empty file input as no file', () => {
    const r = parseMultipart(
      multipart([{ name: 'resume', value: '', filename: '' }]),
      'multipart/form-data; boundary=BOUND',
    );
    expect(r.files).toEqual({});
  });

  it('rejects a missing boundary and handles json and urlencoded', () => {
    expect(() => parseMultipart(Buffer.from(''), 'multipart/form-data')).toThrow();
    expect(parseBody(Buffer.from('{"a":"1","b":["x"]}'), 'application/json').fields).toEqual({
      a: '1',
      b: ['x'],
    });
    expect(parseBody(Buffer.from('a=1&a=2'), 'application/x-www-form-urlencoded').fields).toEqual({
      a: ['1', '2'],
    });
  });
});
