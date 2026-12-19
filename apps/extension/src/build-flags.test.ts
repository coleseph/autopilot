import { describe, expect, it } from 'vitest';
import { BUILD_FLAGS, flagsFor } from './build-flags.js';

describe('extension build flags', () => {
  it.each(['dev', 'staging', 'test', 'PROD', ''])(
    'submit-assist is off for build target %j',
    (t) => {
      expect(flagsFor(t).submitAssistEnabled).toBe(false);
    },
  );

  it('submit-assist is on only for the prod build target', () => {
    expect(flagsFor('prod').submitAssistEnabled).toBe(true);
  });

  it('this (unbundled) build has submit-assist disabled', () => {
    expect(BUILD_FLAGS).toEqual({ buildTarget: 'dev', submitAssistEnabled: false });
  });

  it('flags are frozen', () => {
    expect(Object.isFrozen(BUILD_FLAGS)).toBe(true);
  });
});
