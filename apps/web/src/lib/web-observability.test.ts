import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  logRequestError,
  redirectConsole,
  startWebObservability,
  webLogger,
} from './web-observability.js';
import { countRequest } from './request-count.js';

const LOGGER_KEY = Symbol.for('autopilot.web.logger');
const COUNTER_KEY = Symbol.for('autopilot.web.countRequest');
const SAVED_CONSOLE = { ...console };

afterEach(() => {
  Object.assign(console, SAVED_CONSOLE);
  Reflect.deleteProperty(globalThis, LOGGER_KEY);
  Reflect.deleteProperty(globalThis, COUNTER_KEY);
  vi.restoreAllMocks();
});

function fakeLogger() {
  const lines: { level: string; msg: string; fields: Record<string, unknown> }[] = [];
  const at =
    (level: string) =>
    (msg: string, fields: Record<string, unknown> = {}): void => {
      lines.push({ level, msg, fields });
    };
  const log = {
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
  };
  return { log: log as never, lines };
}

describe('web observability (T-817)', () => {
  it('turns console calls into lines without their text', () => {
    const { log, lines } = fakeLogger();
    const target = {} as Console;
    redirectConsole(log, target);
    const err = Object.assign(new RangeError('secret text'), { digest: 'abc-123' });
    target.error('secret message', err);
    target.log('plain');
    target.warn(Object.assign(new Error('x'), { digest: 'has spaces' }));
    expect(lines.map((l) => l.level)).toEqual(['error', 'info', 'warn']);
    expect(lines[0]?.fields).toMatchObject({ errorClass: 'RangeError', digest: 'abc-123' });
    expect(lines[2]?.fields).not.toHaveProperty('digest');
    expect(JSON.stringify(lines)).not.toContain('secret');
  });

  it('keeps one shared logger and logs request errors through it', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const log = webLogger({ AUTOPILOT_ENV: 'test', LOG_LEVEL: 'info' });
    expect(webLogger()).toBe(log);
    logRequestError(
      Object.assign(new TypeError('hidden'), { digest: 'd-1' }),
      { path: '/jobs/42', method: 'GET', headers: {} },
      { routePath: '/jobs/[id]', routeType: 'render' },
    );
    const text = out.mock.calls.map((c) => String(c[0])).join('');
    expect(text).toContain('web request error');
    expect(text).toContain('d-1');
    expect(text).not.toContain('hidden');
  });

  it('starts the console redirect and the request counter', () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const before = console.log;
    startWebObservability({ AUTOPILOT_ENV: 'local' });
    expect(console.log).not.toBe(before);
    expect(() => {
      countRequest();
    }).not.toThrow();
    startWebObservability({ AUTOPILOT_ENV: 'prod', METRICS_EXPORT: 'none' });
    expect(() => {
      countRequest();
    }).not.toThrow();
  });

  it('counts nothing when no counter is registered', () => {
    expect(() => {
      countRequest();
    }).not.toThrow();
  });
});
