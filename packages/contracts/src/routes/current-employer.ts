import { z } from 'zod';
import { strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * The person's current employer (T-998). Asked once, before the first automatic send, because an
 * application to the employer you still work for can be seen by it. Web and phone, same shapes.
 * Answering for the first time, or tightening, needs no step-up; allowing an employer that was
 * excluded needs one (the PUT), so nobody who gets hold of a session quietly lifts the exclusion.
 * Employer names are S2: they appear in these bodies and nowhere else (no audit row, log or trace).
 */
const AUTH_PEOPLE: AuthPolicy = { kind: 'authenticated', audiences: ['web', 'mobile'] };

export const EMPLOYER_ANSWERS_MAX = 10;

export const EmployerChoice = z.enum(['never', 'usual', 'left']);
export type EmployerChoice = z.infer<typeof EmployerChoice>;

export const CurrentEmployerClient = z.enum(['web', 'ios', 'android']);

const Entry = strict({
  name: z.string().trim().min(1).max(120),
  answer: EmployerChoice,
});

/** Either the person has no employer now (`none`, no list), or one to ten employers with an answer each. */
export const CurrentEmployerBody = strict({
  none: z.boolean(),
  employers: z.array(Entry).max(EMPLOYER_ANSWERS_MAX),
  client: CurrentEmployerClient,
}).refine((b) => (b.none ? b.employers.length === 0 : b.employers.length > 0), {
  error: 'Say you have no employer, or name at least one',
  path: ['employers'],
});
export type CurrentEmployerBody = z.infer<typeof CurrentEmployerBody>;

export const CurrentEmployerView = z.object({
  /** False until the person has answered: the client asks once. */
  answered: z.boolean(),
  none: z.boolean(),
  employers: z.array(
    z.object({
      name: z.string(),
      answer: EmployerChoice,
      /** The company record this name was matched to when saved (its public name), or null. */
      matchedCompany: z.string().nullable().optional(),
    }),
  ),
});
export type CurrentEmployerView = z.infer<typeof CurrentEmployerView>;

export const currentEmployerGet = defineContract({
  id: 'currentEmployer.get',
  method: 'GET',
  path: '/v1/current-employer',
  response: CurrentEmployerView,
  auth: AUTH_PEOPLE,
});

/**
 * The first answer, or a change that only keeps or adds exclusions. A body that would remove or
 * relax a `never` is 409 `needs_step_up_route`: use the step-up PUT.
 */
export const currentEmployerPatch = defineContract({
  id: 'currentEmployer.patch',
  method: 'PATCH',
  path: '/v1/current-employer',
  body: CurrentEmployerBody,
  response: CurrentEmployerView,
  auth: AUTH_PEOPLE,
});

/** Replaces the answers, including allowing or replacing an excluded employer: always step-up. */
export const currentEmployerPut = defineContract({
  id: 'currentEmployer.put',
  method: 'PUT',
  path: '/v1/current-employer',
  body: CurrentEmployerBody,
  response: CurrentEmployerView,
  auth: AUTH_PEOPLE,
  stepUp: true,
});
