import { describe, expect, it, vi } from 'vitest';
import { watchTrustedPress, type PressTarget } from './listener.js';

type Cb = (e: { readonly isTrusted: boolean }) => void;

function target() {
  const listeners: { type: string; cb: Cb; opts: unknown }[] = [];
  const t: PressTarget = {
    addEventListener: (type, cb, opts) => {
      listeners.push({ type, cb, opts });
    },
    removeEventListener: (type, cb) => {
      const i = listeners.findIndex((l) => l.type === type && l.cb === cb);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  return { t, listeners };
}

describe("the one listener: the person's own press (T-754 D17)", () => {
  it('is one passive capture listener for click', () => {
    const { t, listeners } = target();
    watchTrustedPress(t, vi.fn());
    expect(listeners).toHaveLength(1);
    expect(listeners[0]?.type).toBe('click');
    expect(listeners[0]?.opts).toEqual({ capture: true, passive: true });
  });

  it('counts a trusted press and never one made by script, ours included', () => {
    const { t, listeners } = target();
    const report = vi.fn();
    watchTrustedPress(t, report);
    const fire = listeners[0]?.cb as Cb;
    fire({ isTrusted: false }); // what pressChoice's click() produces
    fire({ isTrusted: false });
    expect(report).not.toHaveBeenCalled();
    fire({ isTrusted: true });
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('reports that a press happened and nothing about it', () => {
    const { t, listeners } = target();
    const report = vi.fn();
    watchTrustedPress(t, report);
    (listeners[0]?.cb as Cb)({ isTrusted: true });
    expect(report.mock.calls[0]).toEqual([]);
  });

  it('is gone when the session ends', () => {
    const { t, listeners } = target();
    const stop = watchTrustedPress(t, vi.fn());
    stop();
    expect(listeners).toHaveLength(0);
  });
});
