import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { BasicTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { describe, expect, it } from 'vitest';
import { createTraceExporter, scrubSentryEvent, sentryOptions } from './exporters.js';

describe('trace exporter smoke test', () => {
  it('delivers a span to the backend with unsafe attributes removed', async () => {
    const received: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const exporter = createTraceExporter({ url: `http://127.0.0.1:${port}/v1/traces` });
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    const span = provider.getTracer('smoke').startSpan('smoke.span');
    span.setAttribute('http.method', 'GET');
    span.setAttribute('db.statement', 'SELECT secret FROM users');
    span.setStatus({ code: SpanStatusCode.OK });
    span.end();
    await provider.forceFlush();
    await provider.shutdown();
    server.close();
    const body = received.join('');
    expect(body).toContain('smoke.span');
    expect(body).toContain('http.method');
    expect(body).not.toContain('SELECT secret');
    expect(trace).toBeDefined();
  });
});

describe('Sentry scrubbing', () => {
  it('removes user, cookies, bodies, query strings and scrubs values', () => {
    const out = scrubSentryEvent({
      user: { email: 'a@b.co' },
      message: 'failed for jane@example.com',
      request: {
        url: 'https://x.test/p?token=abc',
        cookies: { s: '1' },
        data: { dob: '1990-01-01' },
      },
      exception: { values: [{ type: 'Error', value: 'ssn 123-45-6789' }] },
      breadcrumbs: [{ message: 'click', data: { value: 'secret' } }],
      extra: { password: 'x' },
    });
    const s = JSON.stringify(out);
    for (const bad of [
      'a@b.co',
      'jane@example.com',
      'token=abc',
      '1990-01-01',
      '123-45-6789',
      'secret',
      'password',
    ]) {
      expect(s).not.toContain(bad);
    }
    expect(s).toContain('https://x.test/p');
  });

  it('never sends default PII', () => {
    expect(
      sentryOptions({ dsn: 'https://k@o.ingest.sentry.io/1', environment: 'prod', release: 'abc' })
        .sendDefaultPii,
    ).toBe(false);
  });
});
