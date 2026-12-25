/** Every scenario the fake API serves (T-908 section 2). A new screen adds its file here. */
import { EXPERIENCE_SCENARIOS } from './experience.js';
import { INBOX_SCENARIOS } from './inbox.js';
import { INSIGHT_SCENARIOS } from './insights.js';
import { INTERVIEW_SCENARIOS } from './interviews.js';

export const ALL_SCENARIOS = [
  ...INSIGHT_SCENARIOS,
  ...EXPERIENCE_SCENARIOS,
  ...INBOX_SCENARIOS,
  ...INTERVIEW_SCENARIOS,
] as const;
