import { describe, expect, it } from 'vitest';
import { ApproveRequest, decideApproval, type ApprovalFacts } from '../approval.js';
import { STEP_UP_MAX_AGE_MS, WEEKLY_CAPS } from '../types.js';

const now = new Date('2026-12-19T12:00:00Z');
const base: ApprovalFacts = {
  now,
  action: {
    status: 'pending_approval',
    createdAt: new Date(now.getTime() - 60_000),
    target: 'a@x.test',
    agentType: 'outreach',
    runStatus: 'completed',
  },
  session: { id: 's1', authTime: new Date(now.getTime() - 60_000) },
  killed: false,
  suppressed: false,
  approvalsInSession: 0,
  approvedThisWeek: 0,
  recipientContactedRecently: false,
};
const with_ = (over: Partial<ApprovalFacts>, action: Partial<ApprovalFacts['action']> = {}) =>
  decideApproval({ ...base, ...over, action: { ...base.action, ...action } });

describe('approval guard', () => {
  it('checks the kill switch before suppression, and suppression before anything else', () => {
    expect(with_({ killed: true, suppressed: true })).toEqual({ ok: false, reason: 'kill_switch' });
    expect(
      with_({ suppressed: true, recipientContactedRecently: true, approvedThisWeek: 99 }),
    ).toEqual({ ok: false, reason: 'suppressed' });
  });

  it('approves a fresh pending action', () => {
    expect(with_({})).toEqual({ ok: true });
  });

  it.each([
    ['kill_switch', { killed: true }, {}],
    ['suppressed', { suppressed: true }, {}],
    ['not_pending', {}, { status: 'approved' as const }],
    ['not_pending', {}, { status: 'executed' as const }],
    ['run_not_active', {}, { runStatus: 'killed' }],
    ['expired', {}, { createdAt: new Date(now.getTime() - 8 * 86_400_000) }],
    [
      'step_up_required',
      { session: { id: 's1', authTime: new Date(now.getTime() - STEP_UP_MAX_AGE_MS - 1) } },
      {},
    ],
    ['weekly_cap', { approvedThisWeek: WEEKLY_CAPS.outreach }, {}],
    ['recipient_cooldown', { recipientContactedRecently: true }, {}],
  ] as const)('denies with %s', (reason, over, action) => {
    expect(with_(over, action)).toEqual({ ok: false, reason });
  });

  it('only the first approval in a session needs fresh MFA', () => {
    const stale = { id: 's1', authTime: new Date(now.getTime() - 60 * 60_000) };
    expect(with_({ session: stale, approvalsInSession: 0 })).toEqual({
      ok: false,
      reason: 'step_up_required',
    });
    expect(with_({ session: stale, approvalsInSession: 1 })).toEqual({ ok: true });
  });

  it('the request takes exactly one action id (no bulk approve)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(ApproveRequest.safeParse({ actionId: id }).success).toBe(true);
    expect(ApproveRequest.safeParse({ actionId: [id, id] }).success).toBe(false);
    expect(ApproveRequest.safeParse({ actionIds: [id] }).success).toBe(false);
    expect(ApproveRequest.safeParse({ actionId: id, all: true }).success).toBe(false);
    expect(ApproveRequest.safeParse([{ actionId: id }]).success).toBe(false);
  });
});
