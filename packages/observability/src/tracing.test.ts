import { beforeAll, describe, expect, it } from 'vitest';
import { installTestTracer } from './test-support.js';
import {
  currentTraceId,
  injectCarrier,
  sanitizeSpanAttributes,
  withExtractedContext,
  withSpan,
} from './tracing.js';

beforeAll(() => void installTestTracer());

describe('propagation', () => {
  it('links a worker step to the API request trace', async () => {
    let carrier;
    let apiTrace: string | null = null;
    await withSpan('api.request', () => {
      carrier = injectCarrier();
      apiTrace = currentTraceId();
      return Promise.resolve();
    });
    expect(carrier).toBeDefined();
    const stepTrace = await withExtractedContext(carrier, 'workflow.step', () =>
      Promise.resolve(currentTraceId()),
    );
    expect(stepTrace).toBe(apiTrace);
  });

  it('starts a new root for a missing or malformed carrier', async () => {
    const a = await withExtractedContext(undefined, 's', () => Promise.resolve(currentTraceId()));
    const b = await withExtractedContext({ traceparent: 'garbage' }, 's', () =>
      Promise.resolve(currentTraceId()),
    );
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

describe('span attribute allow-list', () => {
  it('drops statements, queries and unknown attributes', () => {
    const out = sanitizeSpanAttributes({
      'db.statement': 'SELECT * FROM users WHERE email = $1',
      'url.query': 'token=abc',
      'http.url': 'https://x/y?token=abc',
      'http.method': 'GET',
      userId: 'u1',
      random: 'x',
    });
    expect(out).toEqual({ 'http.method': 'GET', userId: 'u1' });
  });
});
