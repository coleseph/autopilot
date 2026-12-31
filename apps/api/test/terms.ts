/**
 * Test helpers for the click gate (T-956 part 4).
 */
import type { FormSchema } from '@autopilot/ats-core';

/** A Greenhouse form with one required field the account answers: the smallest form a send needs. */
export const EMAIL_ONLY_FORM: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    {
      key: 'email',
      signature: 'gh:email',
      label: 'Email',
      family: 'text',
      answerType: 'email',
      options: [],
      required: true,
      section: 'standard',
      sensitivity: 'S1',
      knownIntent: 'email',
    },
  ],
};

export { confirmTermsForTest } from '@autopilot/db/testing';
