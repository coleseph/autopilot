/** extractJobFacts: the requirements and knockouts responders over the same posting. */
import type { ExtractJobFactsOutput } from '@autopilot/llm-gateway';
import { knockoutsOf } from './extract-knockouts.js';
import { requirementsOf, seniorityOf } from './extract-requirements.js';
import { str, type Input } from './util.js';

export const extractJobFacts = (input: Input): ExtractJobFactsOutput => ({
  requirements: requirementsOf(str(input, 'description')),
  seniority: seniorityOf(str(input, 'title')),
  knockouts: knockoutsOf(str(input, 'description')),
});
