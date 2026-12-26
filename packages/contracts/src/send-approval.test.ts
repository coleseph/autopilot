import { describe, expect, it } from 'vitest';
import {
  currentSendApprovalText,
  SendAnswerGroup,
  SendScope,
  SEND_APPROVAL_VERSION,
  SEND_DAILY_MAX,
  sendApprovalState,
} from './send-approval';

const id = '11111111-1111-4111-8111-111111111111';
const scope = {
  profileIds: [id],
  dailyLimit: 5,
  minFit: 70,
  excludedCompanyIds: [],
  answerGroups: ['contact'],
};

describe('send approval contract (T-955)', () => {
  it('keeps the closed answer groups equal to the generated text', () => {
    const keys = currentSendApprovalText().answerGroups.map((g) => g.key);
    expect(keys).toEqual([...SendAnswerGroup.options]);
  });

  it('accepts a valid scope and rejects each out-of-range field and unknown keys', () => {
    expect(SendScope.safeParse(scope).success).toBe(true);
    for (const bad of [
      { ...scope, profileIds: [] },
      { ...scope, dailyLimit: 0 },
      { ...scope, dailyLimit: SEND_DAILY_MAX + 1 },
      { ...scope, minFit: 101 },
      { ...scope, minFit: -1 },
      { ...scope, answerGroups: ['contact', 'cert'] },
      { ...scope, profileIds: ['nope'] },
      { ...scope, extra: 1 },
    ]) {
      expect(SendScope.safeParse(bad).success).toBe(false);
    }
  });

  it('asks when there is no row or the row is for older text, and not for a withdrawal at the current version', () => {
    expect(sendApprovalState(null)).toEqual({ ask: true, active: false });
    expect(sendApprovalState({ status: 'active', textVersion: SEND_APPROVAL_VERSION })).toEqual({
      ask: false,
      active: true,
    });
    expect(sendApprovalState({ status: 'withdrawn', textVersion: SEND_APPROVAL_VERSION })).toEqual({
      ask: false,
      active: false,
    });
    expect(sendApprovalState({ status: 'active', textVersion: 1 }, 2)).toEqual({
      ask: true,
      active: false,
    });
  });
});
