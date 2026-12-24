import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { errorClassOf, installCrashHandlers } from './process.js';

function setup(over: Partial<Parameters<typeof installCrashHandlers>[0]> = {}) {
  const proc = new EventEmitter();
  const report = vi.fn();
  const exit = vi.fn();
  const remove = installCrashHandlers({
    report,
    exit,
    proc: proc as unknown as NodeJS.Process,
    ...over,
  });
  return { proc, report, exit, remove };
}

describe('installCrashHandlers (T-710 F-10 a)', () => {
  it('reports an unhandled rejection with its error class, drains, then exits non-zero', async () => {
    const order: string[] = [];
    const { proc, report, exit } = setup({
      drain: () => {
        order.push('drain');
        return Promise.resolve();
      },
    });
    exit.mockImplementation(() => {
      order.push('exit');
    });
    report.mockImplementation(() => {
      order.push('report');
    });
    proc.emit('unhandledRejection', new TypeError('boom'));
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
    });
    expect(order).toEqual(['report', 'drain', 'exit']);
    expect(report.mock.calls[0]?.[0]).toMatchObject({
      kind: 'unhandledRejection',
      errorClass: 'TypeError',
    });
  });

  it('handles an uncaught exception the same way', async () => {
    const { proc, report, exit } = setup();
    proc.emit('uncaughtException', new RangeError('x'));
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
    });
    expect(report.mock.calls[0]?.[0]).toMatchObject({
      kind: 'uncaughtException',
      errorClass: 'RangeError',
    });
  });

  it('exits at the ceiling when the drain never finishes', async () => {
    const { proc, exit } = setup({
      drain: () => new Promise<void>(() => undefined),
      ceilingMs: 20,
    });
    proc.emit('uncaughtException', new Error('stuck'));
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
    });
  });

  it('exits even when reporting or draining throws, and only once', async () => {
    const { proc, exit } = setup({
      report: () => {
        throw new Error('logger down');
      },
      drain: () => Promise.reject(new Error('close failed')),
    });
    proc.emit('unhandledRejection', 'a string');
    proc.emit('uncaughtException', new Error('second'));
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalled();
    });
    await new Promise<void>((r) => setImmediate(r));
    await new Promise<void>((r) => setImmediate(r));
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('the returned function removes both handlers', () => {
    const { proc, remove } = setup();
    expect(proc.listenerCount('unhandledRejection')).toBe(1);
    remove();
    expect(proc.listenerCount('unhandledRejection')).toBe(0);
    expect(proc.listenerCount('uncaughtException')).toBe(0);
  });

  it('names non-Error values by type', () => {
    expect(errorClassOf('x')).toBe('string');
    expect(errorClassOf(null)).toBe('null');
    expect(errorClassOf(new Error('e'))).toBe('Error');
  });
});
