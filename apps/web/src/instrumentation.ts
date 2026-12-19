import { createFixtureInterviewSource } from './interviews/fixture.js';
import { registerInterviewSource } from './interviews/source.js';
import { createFixtureInsightSource, registerInsightSource } from './today/insight.js';
import { createFixturePracticeSource } from './practice/fixture.js';
import { registerPracticeSource } from './practice/source.js';
import { createFixturePipelineSource } from './pipeline/fixture.js';
import { registerPipelineSource } from './pipeline/source.js';
import { createFixtureReviewSource } from './review/fixture.js';
import { registerReviewSource } from './review/source.js';
import { e2eSessionAllowed, registerSessionSource } from './lib/session.js';

export function register(): void {
  if (process.env.AUTOPILOT_E2E_SESSION === '1' && !e2eSessionAllowed(process.env)) {
    // Fail loudly rather than silently ignoring the flag in a real environment.
    throw new Error('AUTOPILOT_E2E_SESSION is only allowed with AUTOPILOT_ENV=test or local');
  }
  if (e2eSessionAllowed(process.env)) {
    registerSessionSource(() => Promise.resolve({ userId: 'e2e-user', linkPending: false }));
    registerReviewSource(createFixtureReviewSource());
    registerPipelineSource(createFixturePipelineSource());
    registerInterviewSource(createFixtureInterviewSource());
    registerPracticeSource(createFixturePracticeSource());
    registerInsightSource(createFixtureInsightSource());
  }
}
