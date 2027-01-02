/**
 * T-982 AC 6: drafts counted by whether a cover letter was written, per hiring system. A count carries
 * the system and the outcome only: no application, person, job or text.
 */
import { defineCounter } from '@autopilot/observability';

export const coverDrafts = defineCounter({
  name: 'draft.cover',
  description:
    'Drafts by hiring system and whether a cover letter was written or the form has no place for one',
  unit: '1',
  attributes: ['ats', 'outcome'],
  outcomes: ['written', 'no_place', 'not_written'],
});
