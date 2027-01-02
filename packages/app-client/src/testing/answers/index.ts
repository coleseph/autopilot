// Every section's fake answers, collected here. A new section adds its file and one import and one
// entry below; `fake-api.ts` does not change.
import { fakeAnswers as agents } from './agents.js';
import { fakeAnswers as answers } from './answers.js';
import { fakeAnswers as applications } from './applications.js';
import { fakeAnswers as billing } from './billing.js';
import { fakeAnswers as companyPages } from './company-pages.js';
import { fakeAnswers as contacts } from './contacts.js';
import { fakeAnswers as copySheet } from './copy-sheet.js';
import { fakeAnswers as events } from './events.js';
import { fakeAnswers as experience } from './experience.js';
import { fakeAnswers as inbox } from './inbox.js';
import { fakeAnswers as insights } from './insights.js';
import { fakeAnswers as introduce } from './introduce.js';
import { fakeAnswers as interviews } from './interviews.js';
import { fakeAnswers as jobs } from './jobs.js';
import { fakeAnswers as notifications } from './notifications.js';
import { fakeAnswers as onboarding } from './onboarding.js';
import { fakeAnswers as practice } from './practice.js';
import { fakeAnswers as needsYou } from './needs-you.js';
import { fakeAnswers as privacy } from './privacy.js';
import { fakeAnswers as profiles } from './profiles.js';
import { fakeAnswers as review } from './review.js';
import { fakeAnswers as security } from './security.js';
import { fakeAnswers as sendApproval } from './send-approval.js';
import { fakeAnswers as support } from './support.js';
import { fakeAnswers as today } from './today.js';
import { fakeAnswers as visibility } from './visibility.js';

export const allFakeAnswers: readonly [RegExp, unknown][] = [
  ...agents,
  ...answers,
  ...applications,
  ...billing,
  ...companyPages,
  ...contacts,
  ...copySheet,
  ...events,
  ...experience,
  ...inbox,
  ...insights,
  ...introduce,
  ...interviews,
  ...jobs,
  ...needsYou,
  ...notifications,
  ...onboarding,
  ...practice,
  ...privacy,
  ...profiles,
  ...review,
  ...security,
  ...sendApproval,
  ...support,
  ...today,
  ...visibility,
];
