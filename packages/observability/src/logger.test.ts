import { describe, expect, it } from 'vitest';
import { serializeError } from './errors.js';
import { createLogger } from './logger.js';
import { captureLogs, installTestTracer } from './test-support.js';
import { currentTraceId, traceIdToUuid, uuidToTraceId, withSpan } from './tracing.js';

function make() {
  const log = captureLogs();
  return {
    log,
    logger: createLogger({
      service: 'workers',
      env: 'test',
      version: 'abc123',
      destination: log.stream,
    }),
  };
}

describe('logger', () => {
  it('keeps hostile input inside one JSON line (V16.4.1)', () => {
    const { log, logger } = make();
    logger.info('hello\n{"level":"fatal"}\u001b[31m', { route: 'a\nb"}{"x":1' });
    expect(log.raw().trim().split('\n')).toHaveLength(1);
    expect(log.lines()).toHaveLength(1);
  });

  it('adds metadata to every line (V16.2.1)', async () => {
    installTestTracer();
    const { log, logger } = make();
    await withSpan('t', () => {
      logger.child({ userId: 'u1' }).warn('inside', { count: 2 });
      return Promise.resolve();
    });
    logger.info('outside');
    const [inside, outside] = log.lines();
    expect(inside).toMatchObject({
      level: 'warn',
      service: 'workers',
      env: 'test',
      version: 'abc123',
      userId: 'u1',
      count: 2,
    });
    expect(String(inside?.['time'])).toMatch(/Z$/);
    expect(inside?.['traceId']).toBeTypeOf('string');
    expect(outside?.['traceId']).toBeUndefined();
  });

  it('drops child bindings that are not safe keys', () => {
    const { log, logger } = make();
    logger.child({ email: 'a@b.co' } as never).info('x');
    expect(log.raw()).not.toContain('a@b.co');
  });
});

describe('serializeError', () => {
  it('drops pg detail and zod received values, keeps codes', () => {
    const pg = Object.assign(new Error('duplicate'), {
      code: '23505',
      constraint: 'u_key',
      detail: 'Key (email)=(jane@example.com) exists',
      where: 'row',
    });
    const s = JSON.stringify(serializeError(pg));
    expect(s).toContain('23505');
    expect(s).not.toContain('jane@example.com');
    const zod = Object.assign(new Error('Expected string, received "secret-value"'), {
      issues: [{ path: ['a', 0], code: 'invalid_type', received: 'secret-value' }],
    });
    const z = JSON.stringify(serializeError(zod));
    expect(z).toContain('a.0');
    expect(z).not.toContain('secret-value');
  });

  it('reduces Postgres messages to the SQLSTATE', () => {
    const pg = Object.assign(new Error('invalid input syntax for type uuid: "jane"'), {
      code: '22P02',
    });
    const out = serializeError(pg);
    expect(out.message).toBe('database error');
    expect(out.code).toBe('22P02');
  });

  it('T-105: a failed query keeps its statement and loses every bound value', () => {
    // The shape of DrizzleQueryError (drizzle-orm 0.45): no code of its own, values in the message.
    const err = new Error(
      'Failed query: insert into t (a, b) values ($1, $2)\nparams: Plantedco,187654,two\nlines',
      { cause: Object.assign(new Error('value "Plantedco"'), { code: '22008' }) },
    );
    for (const env of ['prod', 'dev']) {
      const out = serializeError(err, { env });
      expect(out.message).toBe(
        'Failed query: insert into t (a, b) values ($1, $2)\nparams: [SCRUBBED:params]',
      );
      expect(out.cause?.code).toBe('22008');
      expect(JSON.stringify(out)).not.toMatch(/Plantedco|187654|two/);
    }
  });

  it('omits the stack when the logger env is prod, even without NODE_ENV', () => {
    expect(serializeError(new Error('x'), { env: 'prod' }).stack).toBeUndefined();
    expect(serializeError(new Error('x'), { env: 'dev' }).stack).toBeDefined();
  });

  it('omits the stack in production', () => {
    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    expect(serializeError(new Error('x')).stack).toBeUndefined();
    process.env['NODE_ENV'] = prev;
  });
});

describe('trace ids', () => {
  it('round-trips hex and uuid forms', () => {
    const hex = '4bf92f3577b34da6a3ce929d0e0e4736';
    const uuid = traceIdToUuid(hex);
    expect(uuid).toBe('4bf92f35-77b3-4da6-a3ce-929d0e0e4736');
    expect(uuidToTraceId(uuid)).toBe(hex);
  });

  it('is null outside a span', () => {
    expect(currentTraceId()).toBeNull();
  });
});
