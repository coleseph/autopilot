/**
 * Fixture data sources for browser tests only. `instrumentation.ts` loads this module by dynamic
 * import, and only in a build made with AUTOPILOT_E2E_BUILD=1, so no fixture ships in the
 * production bundle (T-727, F-23; checked by e2e/bundle.test.ts).
 */
import { createFixtureIntroduceSource } from './introduce/fixture.js';
import { registerIntroduceSource } from './introduce/source.js';
import { createFixtureEventsSource } from './events/fixture.js';
import { registerEventsSource } from './events/source.js';
import { createFixtureInterviewSource } from './interviews/fixture.js';
import { registerInterviewSource } from './interviews/source.js';
import { createFixturePipelineSource } from './pipeline/fixture.js';
import { registerPipelineSource } from './pipeline/source.js';
import { createFixturePracticeSource } from './practice/fixture.js';
import { registerPracticeSource } from './practice/source.js';
import { createFixtureReviewSource } from './review/fixture.js';
import { registerReviewSource } from './review/source.js';
import { registerSessionSource } from './lib/session.js';
import { registerInsightSource } from './today/insight.js';
import { createFixtureInsightSource } from './today/insight-fixture.js';

export function registerE2eSources(): void {
  registerSessionSource(() =>
    Promise.resolve({ userId: 'e2e-user', linkPending: false, aiAsk: false, aiAllowed: true }),
  );
  registerReviewSource(createFixtureReviewSource());
  registerPipelineSource(createFixturePipelineSource());
  registerEventsSource(createFixtureEventsSource());
  registerInterviewSource(createFixtureInterviewSource());
  registerPracticeSource(createFixturePracticeSource());
  registerIntroduceSource(createFixtureIntroduceSource());
  registerInsightSource(createFixtureInsightSource());
}
