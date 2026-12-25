import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CLIENT_CRASH_MAX_FRAMES,
  CLIENT_EVENTS_MAX_BATCH,
  ClientEventsBody,
  type ClientEvent,
} from './client-events';
import { clientEvents } from './routes/client-events';

const base = {
  at: 1200,
  platform: 'ios',
  osMajor: 18,
  appVersion: '1.0.0',
  buildId: '0123456789ab',
} as const;
const EVENTS: Record<ClientEvent['name'], Record<string, unknown>> = {
  'app.start': { name: 'app.start', ...base, coldStartMs: 900, sample: 10 },
  'app.crash': {
    name: 'app.crash',
    ...base,
    kind: 'js_fatal',
    errorClass: 'TypeError',
    screen: 'index',
    uptimeMs: 5000,
    frames: [{ b: 0, l: 1042, c: 17 }],
    restarted: true,
  },
  'screen.slow': { name: 'screen.slow', ...base, screen: 'index', renderMs: 800, sample: 1 },
  'call.failed': {
    name: 'call.failed',
    ...base,
    route: 'auth.me',
    status: 503,
    errorCode: 'unavailable',
    durationMs: 3100,
    traceId: '0af7651916cd43dd8448eb211c80319c',
  },
};
const ok = (events: unknown[]) => ClientEventsBody.safeParse({ events }).success;

describe('client events contract (T-936 AC 1)', () => {
  it('accepts each event as the design lists it', () => {
    for (const ev of Object.values(EVENTS)) expect(ok([ev])).toBe(true);
    expect(ok(Object.values(EVENTS))).toBe(true);
  });

  it('refuses an extra key on every event, on a frame and on the body', () => {
    for (const ev of Object.values(EVENTS)) expect(ok([{ ...ev, message: 'x' }])).toBe(false);
    const crash = EVENTS['app.crash'];
    expect(ok([{ ...crash, frames: [{ b: 0, l: 1, c: 1, fn: 'onPress' }] }])).toBe(false);
    expect(ClientEventsBody.safeParse({ events: [EVENTS['app.start']], userId: 'u' }).success).toBe(
      false,
    );
  });

  it('refuses a string in a number field, a long string, an unknown name and an unknown enum value', () => {
    const start = EVENTS['app.start'];
    const failed = EVENTS['call.failed'];
    expect(ok([{ ...start, coldStartMs: '900' }])).toBe(false);
    expect(ok([{ ...start, buildId: 'a'.repeat(200) }])).toBe(false);
    expect(ok([{ ...start, appVersion: '1.0.0-beta+my.name' }])).toBe(false);
    expect(ok([{ ...start, name: 'app.debug' }])).toBe(false);
    expect(ok([{ ...start, platform: 'web' }])).toBe(false);
    expect(
      ok([{ ...EVENTS['app.crash'], errorClass: 'Cannot read property x of undefined' }]),
    ).toBe(false);
    expect(ok([{ ...EVENTS['screen.slow'], screen: 'settings/John Smith' }])).toBe(false);
    expect(ok([{ ...failed, route: 'Auth.me' }])).toBe(false);
    expect(ok([{ ...failed, route: 'auth.me?x=1' }])).toBe(false);
    expect(ok([{ ...failed, errorCode: 'boom' }])).toBe(false);
    expect(ok([{ ...failed, traceId: '0'.repeat(32) }])).toBe(false);
    expect(ok([{ ...failed, status: 200 }])).toBe(false);
    expect(ok([{ ...failed, status: 0 }])).toBe(true);
  });

  it('bounds the batch, the frames and the numbers', () => {
    const start = EVENTS['app.start'];
    expect(ok(Array.from({ length: CLIENT_EVENTS_MAX_BATCH }, () => start))).toBe(true);
    expect(ok(Array.from({ length: CLIENT_EVENTS_MAX_BATCH + 1 }, () => start))).toBe(false);
    expect(ok([])).toBe(false);
    const frame = { b: 0, l: 1, c: 0 };
    const crash = EVENTS['app.crash'];
    expect(
      ok([{ ...crash, frames: Array.from({ length: CLIENT_CRASH_MAX_FRAMES }, () => frame) }]),
    ).toBe(true);
    expect(
      ok([{ ...crash, frames: Array.from({ length: CLIENT_CRASH_MAX_FRAMES + 1 }, () => frame) }]),
    ).toBe(false);
    expect(ok([{ ...crash, frames: [{ b: 10, l: 1, c: 0 }] }])).toBe(false);
    expect(ok([{ ...EVENTS['screen.slow'], renderMs: 499 }])).toBe(false);
    expect(ok([{ ...start, sample: 5 }])).toBe(false);
    expect(ok([{ ...start, osMajor: 9.5 }])).toBe(false);
  });

  it('is open to the phone only, rate limited, with a 16 KB body cap', () => {
    expect(clientEvents.auth).toEqual({ kind: 'authenticated', audiences: ['mobile'] });
    expect(clientEvents.rateLimit).toBe('client_events');
    expect(clientEvents.bodyLimitBytes).toBe(16 * 1024);
  });
});

/** Every string leaf of a schema, with the reason it is or is not bounded. */
function stringLeaves(schema: z.ZodType, path: string, out: string[]): void {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const type = def['type'];
  const child = (s: unknown, p: string) => {
    stringLeaves(s as z.ZodType, p, out);
  };
  if (type === 'object') {
    for (const [k, v] of Object.entries(def['shape'] as Record<string, unknown>))
      child(v, `${path}.${k}`);
  } else if (type === 'array') {
    child(def['element'], `${path}[]`);
  } else if (type === 'union') {
    (def['options'] as unknown[]).forEach((o, i) => {
      child(o, `${path}|${String(i)}`);
    });
  } else if (type === 'string') {
    const checks = (def['checks'] ?? []) as { _zod: { def: { check: string; format?: string } } }[];
    const anchored = checks.some(
      (c) => c._zod.def.check === 'string_format' && c._zod.def.format === 'regex',
    );
    if (!anchored) out.push(path);
  } else if (!['enum', 'literal', 'number', 'boolean'].includes(type as string)) {
    out.push(`${path}: ${String(type)}`);
  }
}

describe('client events schema walker (T-936 AC 1, design section 1)', () => {
  it('has no string leaf that is not an enum, a literal or a bounded regex', () => {
    const out: string[] = [];
    stringLeaves(ClientEventsBody, 'body', out);
    expect(out).toEqual([]);
  });

  it('catches a free string, a record or an unknown node', async () => {
    const { z: zod } = await import('zod');
    const out: string[] = [];
    stringLeaves(
      zod.strictObject({ a: zod.string().max(10), b: zod.record(zod.string(), zod.number()) }),
      'x',
      out,
    );
    expect(out).toEqual(['x.a', 'x.b: record']);
  });

  it('every regex is anchored at both ends', () => {
    const sources: string[] = [];
    const visit = (s: z.ZodType) => {
      const def = (s as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
      if (def['type'] === 'object')
        Object.values(def['shape'] as Record<string, z.ZodType>).forEach(visit);
      if (def['type'] === 'array') visit(def['element'] as z.ZodType);
      if (def['type'] === 'union') (def['options'] as z.ZodType[]).forEach(visit);
      for (const c of (def['checks'] ?? []) as { _zod: { def: { pattern?: RegExp } } }[])
        if (c._zod.def.pattern) sources.push(c._zod.def.pattern.source);
    };
    visit(ClientEventsBody);
    expect(sources.length).toBeGreaterThan(0);
    for (const src of sources) expect(src.startsWith('^') && src.endsWith('$')).toBe(true);
  });
});
