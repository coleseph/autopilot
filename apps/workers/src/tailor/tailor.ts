/**
 * Tailoring step (T-401). Loads the user's citable facts and the posting inside the user's
 * transaction, then, outside any transaction, selects facts deterministically, calls the
 * tailorResume route once and assembles a document the provenance validator accepts. Nothing the
 * model adds survives unless a cited fact supports it; when the model is unavailable or there is
 * nothing citable, the outcome is needs_you, never an unvalidated document.
 *
 * The result is returned to the caller (the application workflow); T-402 renders and stores it as
 * an artifact with `fact_ids`, `prompt_version` and the validator report. No fact or resume text
 * is logged or put on a span.
 */
import {
  assembleTailoredResume,
  buildVoiceContext,
  postingTermsFrom,
  selectFacts,
  toTailorRouteInput,
  type ProvenanceContext,
  type ProvenanceReport,
  type StyleFeatures,
  type TailoredResume,
  type VoiceRules,
} from '@autopilot/core';
import { loadTailoringInputs, type DataAccess } from '@autopilot/db';
import { isLlmError, tailorResume, type Gateway } from '@autopilot/llm-gateway';
import { withSpan } from '@autopilot/observability';

export interface TailorDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
}

export type TailorNeedsYouReason =
  'job_not_found' | 'no_citable_facts' | 'model_refused' | 'over_budget' | 'model_failed';

export type TailorOutcome =
  | {
      readonly kind: 'ok';
      readonly doc: TailoredResume;
      readonly report: ProvenanceReport;
      readonly factIds: readonly string[];
      readonly dropped: number;
      readonly fallbackRoles: number;
      readonly promptVersion: string;
      readonly costUsdMicros: number;
    }
  | { readonly kind: 'needs_you'; readonly reason: TailorNeedsYouReason };

/** Voice rules for a resume: no first person ever; dashes and exclamations follow the user. */
export function resumeVoiceRules(style: StyleFeatures | null): VoiceRules {
  return {
    avoidFirstPerson: true,
    avoidEmDash: style?.reliable === true ? !style.usesEmDash : false,
    avoidExclamation: true,
  };
}

export async function tailorResumeForJob(
  deps: TailorDeps,
  req: { readonly userId: string; readonly jobId: string },
): Promise<TailorOutcome> {
  return withSpan(
    'tailor.resume',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.kind === 'ok' ? 'ok' : out.reason);
      if (out.kind === 'ok') {
        span.setAttribute('count', out.factIds.length);
        span.setAttribute('promptVersion', out.promptVersion);
      }
      return out;
    },
    { jobId: req.jobId },
  );
}

async function run(
  deps: TailorDeps,
  req: { readonly userId: string; readonly jobId: string },
): Promise<TailorOutcome> {
  const inputs = await deps.data.withUserTx(req.userId, (tx) =>
    loadTailoringInputs(tx, req.userId, req.jobId),
  );
  if (inputs === null) return { kind: 'needs_you', reason: 'job_not_found' };

  const postingTerms = postingTermsFrom(inputs.posting.requirements);
  const selection = selectFacts(inputs.facts, inputs.roles, postingTerms);
  if (selection.length === 0) return { kind: 'needs_you', reason: 'no_citable_facts' };

  const voice = buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases);
  const input = toTailorRouteInput(
    selection,
    inputs.skills,
    { title: inputs.posting.title, company: inputs.posting.company, terms: postingTerms },
    voice,
  );
  if (input.facts.length === 0) return { kind: 'needs_you', reason: 'no_citable_facts' };

  let result;
  try {
    result = await deps.gateway.run(tailorResume, { userId: req.userId }, input);
  } catch (err) {
    if (isLlmError(err, 'refused')) return { kind: 'needs_you', reason: 'model_refused' };
    if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable')) {
      return { kind: 'needs_you', reason: 'over_budget' };
    }
    if (isLlmError(err)) return { kind: 'needs_you', reason: 'model_failed' };
    throw err;
  }

  // Citable here means offered: the model saw only the selection, so it may cite only that.
  const offered = new Set(input.facts.map((f) => f.id));
  const ctx: ProvenanceContext = {
    facts: inputs.facts.filter((f) => offered.has(f.id)),
    roles: inputs.roles,
    userSkills: inputs.skills,
    postingTerms,
    bannedPhrases: voice.bannedPhrases,
    voice: resumeVoiceRules(inputs.voice.styleFeatures),
  };
  const assembled = assembleTailoredResume(result.output, selection, ctx);
  if (assembled.doc.sections.length === 0) return { kind: 'needs_you', reason: 'no_citable_facts' };
  return {
    kind: 'ok',
    doc: assembled.doc,
    report: assembled.report,
    factIds: assembled.factIds,
    dropped: assembled.dropped,
    fallbackRoles: assembled.fallbackRoles,
    promptVersion: tailorResume.prompt.version,
    costUsdMicros: result.costUsdMicros,
  };
}
