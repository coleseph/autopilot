import { describe, expect, it } from 'vitest';
import type { FillPlan } from './types.js';
import { FillPlanSchema, toFillPlan } from './wire.js';

const plan: FillPlan = {
  version: 1,
  ats: 'greenhouse',
  ops: [
    {
      kind: 'type',
      signature: 'ats:v1:text:first_name:0',
      label: 'First name',
      sensitivity: 'S2',
      source: 'account',
      factIds: [],
      value: 'Ada',
    },
  ],
  needsYou: [
    { signature: 'ats:v1:text:why:0', label: 'Why us?', required: true, reason: 'no_answer' },
  ],
  skipped: [],
  complete: false,
};

describe('FillPlanSchema', () => {
  it('round-trips a plan', () => {
    expect(toFillPlan(FillPlanSchema.parse(plan))).toEqual(plan);
  });

  it('rejects unknown keys (no smuggled fields)', () => {
    expect(FillPlanSchema.safeParse({ ...plan, extra: 1 }).success).toBe(false);
    const op = { ...plan.ops[0], submit: true };
    expect(FillPlanSchema.safeParse({ ...plan, ops: [op] }).success).toBe(false);
  });

  it('rejects unknown op kinds such as a submit op', () => {
    const op = { ...plan.ops[0], kind: 'submit' };
    expect(FillPlanSchema.safeParse({ ...plan, ops: [op] }).success).toBe(false);
  });

  it('bounds file size at 10 MiB', () => {
    const file = {
      fileId: 'f1',
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      size: 10 * 1024 * 1024 + 1,
    };
    const op = { ...plan.ops[0], kind: 'attach', file };
    delete (op as { value?: string }).value;
    expect(FillPlanSchema.safeParse({ ...plan, ops: [op] }).success).toBe(false);
  });
});
