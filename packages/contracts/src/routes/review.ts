import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Review and approve screen data (T-412, docs/plan/07_UX_SPEC.md section 3). Mirrors the core
 * provenance types so the web app can re-run the validator on an edit. Sensitive (S3) answers are
 * returned without a value: the screen never shows them and this route never sends them.
 */
const applicationOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'application',
  idParam: 'applicationId',
};

const Ref = z.string().min(1).max(64);
const Claim = z.object({ text: z.string().max(2000), factIds: z.array(Ref).max(50) });

const Section = z.object({
  roleId: Ref,
  header: z.object({
    title: z.string().max(300),
    employer: z.string().max(300).nullable(),
    startDate: z.string().max(10).nullable(),
    endDate: z.string().max(10).nullable(),
    isCurrent: z.boolean(),
  }),
  bullets: z.array(Claim).max(30),
});

export const ReviewResume = z.object({
  summary: Claim.nullish(),
  sections: z.array(Section).max(30),
  skills: z.array(z.string().max(100)).max(100),
});

export const ReviewAnswerSource = z.enum(['bank', 'pack', 'derived', 'composed', 'needs_you']);

export const ApplicationReview = z.object({
  applicationId: Id,
  posting: z.object({
    title: z.string(),
    company: z.string(),
    requirements: z.array(z.string()),
  }),
  resume: ReviewResume,
  coverLetter: z
    .object({
      text: z.string().max(10000),
      factIds: z.array(Ref).max(50),
      firstApprovalPending: z.boolean(),
    })
    .nullable(),
  /** What the provenance validator needs to re-check an edit. */
  context: z.object({
    facts: z.array(
      z.object({
        id: Ref,
        itemId: Ref,
        text: z.string(),
        metricValue: z.number().nullable(),
        tools: z.array(z.string()),
      }),
    ),
    roles: z.array(
      z.object({
        id: Ref,
        title: z.string(),
        employer: z.string().nullable(),
        startDate: z.string().nullable(),
        endDate: z.string().nullable(),
        isCurrent: z.boolean(),
      }),
    ),
    userSkills: z.array(z.string()),
    postingTerms: z.array(z.string()),
    bannedPhrases: z.array(z.string()),
    voice: z
      .object({
        avoidEmDash: z.boolean(),
        avoidExclamation: z.boolean(),
        avoidFirstPerson: z.boolean(),
      })
      .nullable(),
  }),
  answers: z.array(
    z.object({
      fieldLabel: z.string(),
      source: ReviewAnswerSource,
      /** Null while the answer needs the user, and always null when `sensitive`. */
      value: z.string().nullable(),
      sensitive: z.boolean(),
      factIds: z.array(Ref),
    }),
  ),
});
export type ApplicationReview = z.infer<typeof ApplicationReview>;

export const applicationsReview = defineContract({
  id: 'applications.review',
  method: 'GET',
  path: '/v1/applications/:applicationId/review',
  params: strict({ applicationId: Id }),
  response: ApplicationReview,
  auth: applicationOwner,
});
