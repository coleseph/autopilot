import { createLog, DROPPED, errorClass, formatLog } from './log';

describe('app log (T-911 R12)', () => {
  it('emits an event and a plain id', () => {
    expect(formatLog('session.refresh.ok')).toBe('session.refresh.ok');
    expect(formatLog('session.refresh.failed', 'ApiError')).toBe('session.refresh.failed ApiError');
  });

  it.each([
    ['an email', 'cole@example.com'],
    ['free text', 'Prefer not to say'],
    ['an SSN', '123-45-6789'],
    ['a bearer token', 'Bearer abcdefghijkl'],
    ['a long secret', `a1${'b'.repeat(60)}`],
    ['a JWT', `eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`],
  ])('drops %s rather than masking it', (_name, detail) => {
    const line = formatLog('ev', detail);
    expect(line).toBe(`ev ${DROPPED}`);
    expect(line).not.toContain(detail);
  });

  it('emits nothing for an event name that is not a plain dotted name', () => {
    expect(formatLog('Hello cole@example.com')).toBeNull();
    expect(formatLog('')).toBeNull();
  });

  it('keeps only the class name of an error', () => {
    const err = new TypeError('token r_abc leaked into a message');
    expect(errorClass(err)).toBe('TypeError');
    expect(errorClass('a string')).toBe('UnknownError');
    const odd = new Error('x');
    odd.name = 'has spaces in it';
    expect(errorClass(odd)).toBe('UnknownError');
  });

  it('writes nothing when there is no sink (release builds)', () => {
    const lines: string[] = [];
    createLog(null)('ev', 'id');
    const log = createLog((l) => lines.push(l));
    log('ev', 'id-1');
    log('Bad Event');
    expect(lines).toEqual(['ev id-1']);
  });
});
