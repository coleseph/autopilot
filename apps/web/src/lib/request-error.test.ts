import { Writable } from 'node:stream';
import { createLogger } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import { redirectConsole } from './web-observability.js';
import {
  reportRequestError,
  routeOf,
  type RequestErrorLine,
  type RequestErrorSink,
} from './request-error.js';

// Built at run time so no key-shaped literal sits in the source for secret scanners.
const SECRET = ['sk-ant', 'api03', 'PLANTEDSECRETPLANTEDSECRETPLANTED'].join('-');
const EMAIL = 'jane.doe@example.com';

function recorder(): { sink: RequestErrorSink; lines: RequestErrorLine[]; counted: string[] } {
  const lines: RequestErrorLine[] = [];
  const counted: string[] = [];
  return {
    lines,
    counted,
    sink: {
      log: (l) => lines.push(l),
      count: (t) => counted.push(t),
    },
  };
}

const REQ = { path: '/review/abc?x=1', method: 'GET', headers: {} };

describe('onRequestError line (T-817)', () => {
  it('T-817 AC 1: one line with the digest and a trace id, and nothing from the message or stack', () => {
    const r = recorder();
    const err = Object.assign(new TypeError(`bad value ${SECRET} for ${EMAIL}`), {
      digest: '1234567890',
    });
    reportRequestError(r.sink, err, REQ, {
      routePath: '/review/[applicationId]',
      routeType: 'render',
    });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({
      event: 'web_request_error',
      route: '/review/:applicationId',
      routeType: 'render',
      method: 'GET',
      errorClass: 'TypeError',
      digest: '1234567890',
    });
    expect(r.lines[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
    const text = JSON.stringify(r.lines);
    expect(text).not.toContain('PLANTEDSECRET');
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain('/review/abc');
    expect(r.counted).toEqual(['render']);
  });

  it('T-817 AC 1: keeps the caller trace id, an API error code (never its message) and a bounded class', () => {
    const r = recorder();
    class ApiError extends Error {
      readonly code = 'not_found';
    }
    const traceparent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
    reportRequestError(
      r.sink,
      new ApiError(`row for ${EMAIL} is missing`),
      { path: '/x', method: 'POST', headers: { traceparent } },
      { routePath: '/answers', routeType: 'action' },
    );
    expect(r.lines[0]).toMatchObject({
      traceId: 'a'.repeat(32),
      errorClass: 'Error',
      errorCode: 'not_found',
      routeType: 'action',
    });
    expect(JSON.stringify(r.lines)).not.toContain(EMAIL);
  });

  it('drops a digest or error code that is not a token, and maps an unknown route type to other', () => {
    const r = recorder();
    reportRequestError(
      r.sink,
      Object.assign(new Error('x'), { digest: `has spaces ${SECRET}`, code: EMAIL }),
      { path: '/', method: 'TRACE', headers: { traceparent: 'garbage' } },
      { routePath: '/a b/[[...rest]]', routeType: 'weird' },
    );
    expect(r.lines[0]?.digest).toBeUndefined();
    expect(r.lines[0]?.errorCode).toBeUndefined();
    expect(r.lines[0]).toMatchObject({ method: 'OTHER', routeType: 'other', route: '/ab/:rest' });
    expect(r.counted).toEqual(['other']);
  });

  it('turns dynamic segments into names', () => {
    expect(routeOf('/interviews/[itemId]/prep')).toBe('/interviews/:itemId/prep');
    expect(routeOf('')).toBe('/');
  });
});

describe('console output (T-817)', () => {
  it('T-817 AC 4: console calls become structured lines without their text', () => {
    const out: string[] = [];
    const dest = new Writable({
      write(chunk: Buffer, _enc, cb) {
        out.push(chunk.toString());
        cb();
      },
    });
    const log = createLogger({ service: 'web', env: 'test', version: 't', destination: dest });
    const fake = { ...console };
    redirectConsole(log, fake);
    fake.error(`Error: ${SECRET}`, Object.assign(new RangeError(EMAIL), { digest: '42' }));
    fake.log(`plain ${EMAIL}`);
    const lines = out.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      level: 'error',
      service: 'web',
      event: 'web_console',
      errorClass: 'RangeError',
      digest: '42',
    });
    expect(lines[1]).toMatchObject({ level: 'info', event: 'web_console' });
    const text = out.join('');
    expect(text).not.toContain('PLANTEDSECRET');
    expect(text).not.toContain(EMAIL);
  });
});
