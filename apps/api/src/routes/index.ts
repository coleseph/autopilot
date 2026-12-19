import type { FastifyInstance } from 'fastify';
import { registerAuthRoutes } from './auth';
import { registerFileRoutes } from '../files/routes';
import { registerHealthRoutes } from './health';
import { registerOnboardingRoutes } from '../onboarding/routes';
import { registerPrivacyRoutes } from '../privacy/routes';
import { registerProfileRoutes } from '../profiles/routes';
import { registerSupportRoutes } from '../support/routes';
import { registerPreferenceRoutes } from '../preferences/routes';
import { registerVoiceRoutes } from '../voice/routes';
import { registerInboxRoutes } from '../inbox/routes';
import { registerAnswerRoutes } from '../answers/routes';
import { registerMetaRoutes } from './meta';
import { registerExperienceRoutes } from '../experience/routes';
import { registerApplicationRoutes } from '../applications/routes';
import { registerInterviewRoutes } from '../interviews/routes';
import { registerNeedsYouRoutes } from '../needs-you/routes';
import { registerExtensionRoutes } from '../extension/routes';
import { registerQueueRoutes } from '../queue/routes';
import { registerBillingRoutes } from '../billing/routes';
import { registerOutreachRoutes } from '../outreach/routes';
import { registerPracticeRoutes } from '../practice/routes';
import { registerAgentRoutes } from '../agents/routes';

/** Registers every route module. Routes outside defineRoute are rejected by the onRoute hook. */
export function registerRoutes(app: FastifyInstance): void {
  registerHealthRoutes(app);
  registerMetaRoutes(app);
  registerFileRoutes(app);
  registerProfileRoutes(app);
  registerSupportRoutes(app);
  registerAuthRoutes(app);
  registerVoiceRoutes(app);
  registerPrivacyRoutes(app);
  registerOnboardingRoutes(app);
  registerPreferenceRoutes(app);
  registerInboxRoutes(app);
  registerAnswerRoutes(app);
  registerExperienceRoutes(app);
  registerApplicationRoutes(app);
  registerNeedsYouRoutes(app);
  registerInterviewRoutes(app);
  registerExtensionRoutes(app);
  registerQueueRoutes(app);
  registerBillingRoutes(app);
  registerOutreachRoutes(app);
  registerPracticeRoutes(app);
  registerAgentRoutes(app);
}
