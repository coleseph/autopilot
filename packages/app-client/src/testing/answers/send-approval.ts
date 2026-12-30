// Fake answers for the send approval routes (T-955). Each section keeps its own, and `index.ts` collects them.
import { SEND_APPROVAL_TEXT } from '@autopilot/contracts';
import { ID } from './shared.js';

const VIEW = {
  version: 1,
  text: JSON.parse(JSON.stringify(SEND_APPROVAL_TEXT)) as unknown,
  approval: {
    status: 'active',
    textVersion: 1,
    scope: {
      profileIds: [ID],
      dailyLimit: 5,
      minFit: 0,
      excludedCompanyIds: [],
      answerGroups: ['contact'],
    },
    grantedAt: '2026-12-19T00:00:00.000Z',
    changedAt: '2026-12-19T00:00:00.000Z',
    withdrawnAt: null,
  },
  ask: false,
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/send-approval$/u, VIEW],
  [/^PUT \/v1\/send-approval$/u, VIEW],
  [/^PATCH \/v1\/send-approval$/u, VIEW],
  [/^DELETE \/v1\/send-approval$/u, { withdrawnAt: '2026-12-19T00:00:00.000Z', alreadySending: 0 }],
];
