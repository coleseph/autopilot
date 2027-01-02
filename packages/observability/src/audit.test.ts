import { AUDIT_ACTIONS, AUDIT_EMITTERS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';

describe('audit catalog (AC 3)', () => {
  it('every action names an emitting item', () => {
    for (const a of AUDIT_ACTIONS) expect(AUDIT_EMITTERS[a]).toMatch(/^T-\d{3,4}$/);
    expect(Object.keys(AUDIT_EMITTERS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it.each([
    'answers.s3.view',
    'export.request',
    'account.delete.request',
    'auto.enable',
    'agent.action.approve',
    'support.data.view',
    'self_id.update',
  ])('doc 05 section 4 action %s is in the catalog', (a) => {
    expect(AUDIT_ACTIONS as readonly string[]).toContain(a);
  });
});
