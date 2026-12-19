import { describe, expect, it } from 'vitest';
import { resolveMode } from '../mode.js';

describe('gateway mode (AC 3)', () => {
  it('defaults to replay', () => {
    expect(resolveMode({})).toBe('replay');
    expect(resolveMode({ LLM_MODE: 'replay', CI: 'true' })).toBe('replay');
  });

  it('live and record need LLM_ALLOW_LIVE=1', () => {
    expect(() => resolveMode({ LLM_MODE: 'live' })).toThrow(/LLM_ALLOW_LIVE/);
    expect(() => resolveMode({ LLM_MODE: 'record', LLM_ALLOW_LIVE: 'yes' })).toThrow();
    expect(resolveMode({ LLM_MODE: 'live', LLM_ALLOW_LIVE: '1' })).toBe('live');
    expect(resolveMode({ LLM_MODE: 'record', LLM_ALLOW_LIVE: '1', CI: 'false' })).toBe('record');
  });

  it('never allows live or record in CI, even with the flag', () => {
    expect(() => resolveMode({ LLM_MODE: 'live', LLM_ALLOW_LIVE: '1', CI: 'true' })).toThrow(/CI/);
    expect(() => resolveMode({ LLM_MODE: 'record', LLM_ALLOW_LIVE: '1', CI: '1' })).toThrow(/CI/);
  });

  it('rejects unknown modes', () => {
    expect(() => resolveMode({ LLM_MODE: 'yolo' })).toThrow(/unknown/);
  });
});
