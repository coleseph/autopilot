import { PERSON_SENDS_S3_KEYS, PERSON_SENDS_SYSTEMS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { ATS_KINDS, FORM_HOSTS } from '../form/schema.js';
import {
  adapterKindOf,
  fillPathFor,
  isStepSystem,
  NativeFormNotFillableError,
  sendPathFor,
} from '../form/host.js';
import { STEP_S3_KEYS, STEP_SYSTEMS } from './systems.js';

describe('systems where the person sends (T-754 D1)', () => {
  it('the step bundle’s lists are exactly the contracts lists', () => {
    expect([...STEP_SYSTEMS]).toEqual([...PERSON_SENDS_SYSTEMS]);
    expect([...STEP_S3_KEYS]).toEqual([...PERSON_SENDS_S3_KEYS]);
  });

  it('none of them is a system we may send on', () => {
    for (const s of STEP_SYSTEMS) {
      expect((ATS_KINDS as readonly string[]).includes(s)).toBe(false);
      expect((FORM_HOSTS as readonly string[]).includes(s)).toBe(false);
    }
  });

  it('every one gets the step filler, and only that', () => {
    for (const s of STEP_SYSTEMS) {
      expect(fillPathFor(s)).toEqual({ kind: 'person_sends', system: s });
      expect(isStepSystem(s)).toBe(true);
    }
    expect(fillPathFor('greenhouse')).toEqual({ kind: 'adapter', ats: 'greenhouse' });
    expect(fillPathFor('autopilot')).toEqual({ kind: 'in_app' });
    expect(isStepSystem('greenhouse')).toBe(false);
    expect(() => fillPathFor('linkedin' as never)).toThrow(NativeFormNotFillableError);
  });

  it('every send path throws for them: no adapter, plan, runner or gate receives one', () => {
    for (const s of STEP_SYSTEMS) {
      expect(() => sendPathFor(s as never)).toThrow(NativeFormNotFillableError);
      expect(() => adapterKindOf(s as never)).toThrow(NativeFormNotFillableError);
    }
  });
});
