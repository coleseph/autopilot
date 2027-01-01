/** Route fixtures of the step-fill routes (T-754), kept apart for the file-length limit. */
import type { RouteFixture } from './authz-matrix';
import { R1 } from './helpers';

export const STEP_FILL_FIXTURES: Record<string, RouteFixture> = {
  'extension.step_fill_open': { body: { url: 'https://apply.workable.com/exampleco/j/ABC/apply' } },
  'extension.step_fill_notice': { body: { system: 'workable', version: 'fill-notice-v1' } },
  'extension.step_fill_permission': { body: { system: 'workable', granted: true } },
  'extension.step_fill_values': {
    body: {
      sessionId: R1,
      url: 'https://apply.workable.com/exampleco/j/ABC/apply',
      answerKeys: ['email'],
      questionKeys: [],
    },
  },
  'extension.step_fill_result': {
    body: { sessionId: R1, filled: 1, hadValue: 0, yours: 0, neverFilled: 0, s3Keys: [] },
  },
  'extension.step_fill_ended': { body: { sessionId: R1, reason: 'stopped' } },
  'extension.step_fill_confirmed': {
    body: {
      sessionId: R1,
      url: 'https://apply.workable.com/exampleco/j/ABC/apply',
      trustedPress: true,
    },
  },
  'applications.report_sent': { params: { applicationId: R1 }, body: { sent: true } },
};
