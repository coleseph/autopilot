import { createLogger } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import { apiLogger } from '../src/compose';
import { testApp } from './helpers';

/** T-804: the violation line must survive the real redacting logger (a fake logger hid its loss). */
describe('POST /v1/csp-report through the redacting logger (T-804)', () => {
  it('logs directive, blocked and path, and nothing from the query', async () => {
    let buf = '';
    const real = createLogger({
      service: 'api',
      env: 'test',
      version: 'x',
      destination: { write: (s: string) => void (buf += s) },
    });
    const app = await testApp({ logger: apiLogger(real) });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/csp-report',
      headers: { 'content-type': 'application/csp-report' },
      payload: JSON.stringify({
        'csp-report': {
          'document-uri':
            'https://app.example.test/applications/018f0000-0000-7000-8000-000000000001/copy?token=secret',
          'effective-directive': 'script-src-elem',
          'blocked-uri': 'https://evil.example.net/x.js?cookie=1',
        },
      }),
    });
    expect(res.statusCode).toBe(200);
    const line = JSON.parse(buf.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({
      event: 'csp_violation',
      directive: 'script-src-elem',
      blocked: 'https://evil.example.net',
      path: '/applications/:id/copy',
    });
    expect(buf).not.toContain('secret');
    expect(buf).not.toContain('cookie');
  });
});
