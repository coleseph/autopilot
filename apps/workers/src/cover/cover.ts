/**
 * Cover letters (T-403). Loads the user's citable facts and the posting inside the user's
 * transaction, then, outside any transaction, selects facts deterministically, calls the
 * coverLetter route (one retry that carries only issue codes, never rejected text) and assembles a
 * letter the provenance checks accept. Nothing the model adds survives unless a cited fact (or, for
 * a context sentence, the posting) supports it. The first letter written for a profile needs the
 * user's approval (AC 1): the outcome says so, and `approveCoverTemplateFor` records it. No fact or
 * letter text is logged or put on a span.
 */
import {
  assembleCoverLetter,
  buildVoiceContext,
  postingTermsFrom,
  renderCoverLetter,
  kindLabel,
  selectFacts,
  COVER_LIMIT,
  type CoverLetter,
  type ProvenanceIssue,
} from '@autopilot/core';
import {
  approveCoverTemplate,
  getCoverApproval,
  loadTailoringInputs,
  type DataAccess,
} from '@autopilot/db';
import { coverLetter, isLlmError, type Gateway } from '@autopilot/llm-gateway';
import { withSpan } from '@autopilot/observability';

export interface CoverDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
}

export interface CoverRequest {
  readonly userId: string;
  readonly jobId: string;
  readonly profileId: string;
  /** Name for the sign-off (the user's preferred name); null signs off without one. */
  readonly signoffName: string | null;
}

export type CoverNeedsYouReason =
  | 'job_not_found'
  | 'profile_not_found'
  | 'no_company'
  | 'no_citable_facts'
  | 'model_refused'
  | 'over_budget'
  | 'model_failed'
  | 'compose_failed'
  /** T-924: the user has not allowed AI use at the current version (or withdrew). Not retried. */
  | 'ai_consent_required';

export type CoverOutcome =
  | {
      readonly kind: 'ok';
      readonly letter: CoverLetter;
      readonly text: string;
      readonly factIds: readonly string[];
      /** AC 1: true until the user has approved a cover letter for this profile. */
      readonly requiresApproval: boolean;
      readonly issues: readonly ProvenanceIssue[];
      readonly attempts: number;
      readonly promptVersion: string;
      readonly costUsdMicros: number;
    }
  | { readonly kind: 'needs_you'; readonly reason: CoverNeedsYouReason; readonly failure?: string };

const MAX_FACTS = 12;

export async function composeCoverLetterForJob(
  deps: CoverDeps,
  req: CoverRequest,
): Promise<CoverOutcome> {
  return withSpan(
    'cover.compose',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.kind === 'ok' ? 'ok' : out.reason);
      if (out.kind === 'ok') span.setAttribute('count', out.factIds.length);
      return out;
    },
    { jobId: req.jobId },
  );
}

/** Records the user's approval of the first letter for a profile. False when it is not theirs. */
export async function approveCoverTemplateFor(
  deps: Pick<CoverDeps, 'data'>,
  req: { readonly userId: string; readonly profileId: string },
): Promise<boolean> {
  return deps.data.withUserTx(req.userId, (tx) => approveCoverTemplate(tx, req.profileId));
}

type NeedsYou = Extract<CoverOutcome, { kind: 'needs_you' }>;

/** What a failed model call means for the person; null for an error that is not the model's. */
function llmFailureOutcome(err: unknown): NeedsYou | null {
  if (isLlmError(err, 'consent_required'))
    return { kind: 'needs_you', reason: 'ai_consent_required' };
  if (isLlmError(err, 'refused')) return { kind: 'needs_you', reason: 'model_refused' };
  // A limit of ours is not the person's spent allowance (T-980 D8).
  if (isLlmError(err, 'over_budget') && err.limit === 'product')
    return { kind: 'needs_you', reason: 'model_failed' };
  if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable'))
    return { kind: 'needs_you', reason: 'over_budget' };
  if (isLlmError(err)) return { kind: 'needs_you', reason: 'model_failed' };
  return null;
}

/** The model input and the checking context for one letter. */
function promptParts(
  inputs: NonNullable<Awaited<ReturnType<typeof loadTailoringInputs>>>,
  facts: ReturnType<typeof selectFacts>[number]['facts'],
  company: string,
  terms: readonly string[],
  signoffName: CoverRequest['signoffName'],
) {
  const voice = buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases);
  const posting = {
    company,
    title: inputs.posting.title,
    summary: '',
    terms: terms.slice(0, 30),
  };
  const base = {
    posting: { ...posting, summary: null },
    facts: facts.map((f) => ({ id: f.id, text: f.text.slice(0, 400), ...kindLabel(f) })),
    voice: {
      styleHints: voice.styleHints.slice(0, 8),
      bannedPhrases: voice.bannedPhrases.slice(0, 120),
    },
    limit: { maxWords: COVER_LIMIT.maxWords, maxChars: COVER_LIMIT.maxChars },
  };
  const ctx = {
    facts,
    posting,
    bannedPhrases: voice.bannedPhrases,
    voice: { avoidEmDash: false, avoidExclamation: true, avoidFirstPerson: false },
    signoffName,
  };
  return { base, ctx };
}

async function run(deps: CoverDeps, req: CoverRequest): Promise<CoverOutcome> {
  const loaded = await deps.data.withUserTx(req.userId, async (tx) => ({
    inputs: await loadTailoringInputs(tx, req.userId, req.jobId),
    approval: await getCoverApproval(tx, req.profileId),
  }));
  const { inputs, approval } = loaded;
  if (inputs === null) return { kind: 'needs_you', reason: 'job_not_found' };
  if (approval === 'profile_not_found') return { kind: 'needs_you', reason: 'profile_not_found' };
  const company = inputs.posting.company;
  if (company === null || company.trim() === '') return { kind: 'needs_you', reason: 'no_company' };

  const terms = postingTermsFrom(inputs.posting.requirements);
  const facts = selectFacts(inputs.facts, inputs.roles, terms, { maxRoles: 4, maxFactsPerRole: 4 })
    .flatMap((s) => s.facts)
    .slice(0, MAX_FACTS);
  if (facts.length === 0) return { kind: 'needs_you', reason: 'no_citable_facts' };

  const { base, ctx } = promptParts(inputs, facts, company, terms, req.signoffName);

  let retry: { issueCodes: string[]; droppedPaths: string[] } | null = null;
  let cost = 0;
  let failure = 'unknown';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let result;
    try {
      result = await deps.gateway.run(coverLetter, { userId: req.userId }, { ...base, retry });
    } catch (err) {
      const outcome = llmFailureOutcome(err);
      if (outcome !== null) return outcome;
      throw err;
    }
    cost += result.costUsdMicros;
    const assembled = assembleCoverLetter(result.output, ctx);
    if (assembled.ok) {
      return {
        kind: 'ok',
        letter: assembled.letter,
        text: renderCoverLetter(assembled.letter),
        factIds: assembled.factIds,
        requiresApproval: approval === 'needed',
        issues: assembled.issues,
        attempts: attempt,
        promptVersion: coverLetter.prompt.version,
        costUsdMicros: cost,
      };
    }
    failure = assembled.failure;
    if (assembled.failure === 'declined') break;
    // The retry sees codes and paths only: rejected text never re-enters a prompt.
    retry = {
      issueCodes: [...new Set(assembled.issues.map((i) => i.code))].slice(0, 30),
      droppedPaths: assembled.dropped.filter((p) => p.startsWith('sentences[')).slice(0, 30),
    };
  }
  return { kind: 'needs_you', reason: 'compose_failed', failure };
}
