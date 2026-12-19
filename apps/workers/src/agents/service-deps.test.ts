import { describe, expect, it } from 'vitest';
import { createAgentServiceDeps } from './service-deps.js';

const db = {} as never;
const killSwitch = { isKilled: () => Promise.resolve(false) };

describe('agent service wiring', () => {
  it('always sets the recipient suppression check', () => {
    const deps = createAgentServiceDeps({
      db,
      killSwitch,
      contactKeys: [{ version: 1, key: Buffer.from('a'.repeat(32)) }],
    });
    expect(typeof deps.recipientSuppressed).toBe('function');
    expect(deps.killSwitch).toBe(killSwitch);
  });

  it('refuses to start with no contact key rather than treating nobody as suppressed', () => {
    expect(() => createAgentServiceDeps({ db, killSwitch, contactKeys: [] })).toThrow();
  });

  it('passes a clock through only when given one', () => {
    const now = () => new Date(0);
    const keys = [{ version: 1, key: Buffer.from('a'.repeat(32)) }];
    expect(createAgentServiceDeps({ db, killSwitch, contactKeys: keys, now }).now).toBe(now);
    expect(createAgentServiceDeps({ db, killSwitch, contactKeys: keys }).now).toBeUndefined();
  });
});
