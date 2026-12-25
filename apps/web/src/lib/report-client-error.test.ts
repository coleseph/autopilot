import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportClientError } from './report-client-error.js';
import { isReportableRoute } from './client-error.js';

function page(pathname: string, search: string, hash: string): ReturnType<typeof vi.fn> {
  const sendBeacon = vi.fn(() => true);
  vi.stubGlobal('navigator', { sendBeacon });
  vi.stubGlobal('window', { location: { pathname, search, hash } });
  return sendBeacon;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('client beacon on pages with secrets in the URL (T-817)', () => {
  it('T-817 AC 1: sends nothing from a phone page, whatever its fragment holds', () => {
    const send = page('/m/callback', '?state=STATESECRET', '#code=PAIRSECRET123');
    reportClientError(new Error('boom PAIRSECRET123'));
    expect(send).not.toHaveBeenCalled();
    expect(isReportableRoute('/m/callback')).toBe(false);
    expect(isReportableRoute('/m')).toBe(false);
    expect(isReportableRoute('/menu')).toBe(true);
  });

  it('T-817 AC 1: from any other page it sends the class and the pathname only', async () => {
    const send = page('/applications', '?q=jane@example.com', '#code=PAIRSECRET123');
    reportClientError(Object.assign(new TypeError('jane@example.com'), { name: 'TypeError' }));
    expect(send).toHaveBeenCalledTimes(1);
    const [url, blob] = send.mock.calls[0] as unknown as [string, Blob];
    const text = await blob.text();
    expect(url).toBe('/beacon/error');
    expect(JSON.parse(text)).toEqual({ errorClass: 'TypeError', route: '/applications' });
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('jane@example.com');
  });
});
