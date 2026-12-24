/** T-805: every admin request runs in its own span, ended on response, error or abort. */
import { request as httpRequest } from 'node:http';
import { currentOrigin } from '@autopilot/observability';
import { installTestTracer } from '@autopilot/observability/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addRequestTrace } from './app.js';

describe('admin request span (T-805)', () => {
  const apps: FastifyInstance[] = [];
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  afterEach(async () => {
    release();
    await Promise.all(apps.splice(0).map((a) => a.close()));
  });

  const build = () => {
    const app = Fastify({ logger: false });
    apps.push(app);
    addRequestTrace(app);
    app.get('/ok', () => ({ kind: currentOrigin().kind, traceId: currentOrigin().traceId }));
    app.get('/boom', (_req, reply) => reply.code(500).send({ ok: false }));
    app.get('/slow', async () => {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ok: true };
    });
    return app;
  };

  it('gives each request its own request origin with a fresh W3C trace id', async () => {
    const app = build();
    const a = (await app.inject('/ok')).json<{ kind: string; traceId: string }>();
    const b = (await app.inject('/ok')).json<{ kind: string; traceId: string }>();
    expect(a.kind).toBe('request');
    expect(a.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(a.traceId).not.toBe(b.traceId);
  });

  it('ends the span as an error on a 5xx and cleanly otherwise', async () => {
    const exporter = installTestTracer();
    const app = build();
    await app.inject('/ok');
    await app.inject('/boom');
    const spans = exporter.getFinishedSpans().filter((s) => s.name === 'admin request');
    expect(spans).toHaveLength(2);
    expect(spans.map((s) => s.status.code)).toEqual([0, 2]);
  });

  it('ends the span when the client aborts mid-request', async () => {
    const exporter = installTestTracer();
    const app = build();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const inHandler = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const req = httpRequest({ host: '127.0.0.1', port, path: '/slow' });
    req.on('error', () => undefined);
    req.end();
    await inHandler;
    req.destroy();
    await vi.waitFor(() => {
      const spans = exporter.getFinishedSpans().filter((s) => s.name === 'admin request');
      expect(spans).toHaveLength(1);
      expect(spans[0]?.status.code).toBe(2);
    });
  });
});
