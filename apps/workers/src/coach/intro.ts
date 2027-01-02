/**
 * "Tell me about yourself" and its relatives (T-846 part 2). One run per request:
 *
 * 1. The person's own words pass the S3 screen in code. Anything the screen would cut or is unsure
 *    about stops the run before any model call; the result never says which (security ruling
 *    2026-12-31: a fixed sentence, nothing counted, nothing logged).
 * 2. In the owner's transaction: the confirmed evidence that may go to a model, the voice, and the
 *    posting when the answer is for a job.
 * 3. Outside any transaction: `introAnswer`, with one retry that carries issue codes and the
 *    length direction only. Every piece passes `checkIntro` (facts or the person's own words, no
 *    reason the person did not give, spoken length within 15% of the target).
 *
 * Nothing here logs or puts on a span any fact, word or answer text.
 */
import {
  INTRO_TARGET_SECONDS,
  SPEAKING_WPM,
  buildVoiceContext,
  checkIntro,
  kindLabel,
  postingTermsFrom,
  screenOwnWords,
  type CheckedIntro,
  type CitableFact,
  type IntroKind,
  type ProvenanceIssue,
  type SourceRole,
} from '@autopilot/core';
import {
  IntroSaveError,
  completeIntroRequest,
  failIntroRequest,
  loadIntroInputs,
  loadQueuedIntroRequest,
  lockQueuedIntroRequest,
  saveIntroDraft,
  type DataAccess,
  type IntroInputs,
} from '@autopilot/db';
import { INTRO_ROUTE_LIMITS, introAnswer, isLlmError, type Gateway } from '@autopilot/llm-gateway';
import { withSpan } from '@autopilot/observability';

const REASON_KINDS: readonly IntroKind[] = ['why_leaving', 'gap', 'career_change'];
/** `why_company` is built from what the person says about the company, so it needs words too. */
const NEEDS_WORDS: readonly IntroKind[] = [...REASON_KINDS, 'why_company'];

interface IntroRequest {
  readonly userId: string;
  readonly kind: IntroKind;
  /** The job the answer is for; null for a fair table or a general introduction. */
  readonly jobId: string | null;
  /** What the person typed for this answer, one entry per box. */
  readonly ownWords: readonly string[];
}

type IntroRefusal =
  | 'not_found'
  | 'words_not_clean'
  | 'needs_own_words'
  | 'no_facts'
  | 'declined'
  | 'over_budget'
  | 'failed';

export type IntroOutcome =
  | {
      /** `off_length`: the answer is sound but missed the target after one retry; the person edits. */
      readonly status: 'ready' | 'off_length';
      readonly intro: CheckedIntro;
      readonly promptVersion: string;
    }
  | { readonly status: 'refused'; readonly reason: IntroRefusal };

export interface IntroDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
}

export const targetWordsFor = (kind: IntroKind): number =>
  Math.round((INTRO_TARGET_SECONDS[kind] * SPEAKING_WPM) / 60);

function rolesToSend(inputs: IntroInputs) {
  return inputs.roles
    .map((r: SourceRole) => ({
      itemId: r.id,
      title: r.title.slice(0, 200),
      employer: r.employer?.slice(0, 200) ?? null,
      current: r.isCurrent,
      ...kindLabel(r),
      facts: inputs.facts
        .filter((f) => f.itemId === r.id)
        .slice(0, INTRO_ROUTE_LIMITS.factsPerRole)
        .map((f) => ({ id: f.id, text: f.text.slice(0, INTRO_ROUTE_LIMITS.factChars) })),
    }))
    .filter((r) => r.facts.length > 0)
    .slice(0, INTRO_ROUTE_LIMITS.roles);
}

function retryOf(
  issues: readonly ProvenanceIssue[],
  direction: 'shorter' | 'longer' | null,
): { issueCodes: string[]; droppedPaths: string[]; direction: 'shorter' | 'longer' | null } {
  return {
    issueCodes: [...new Set(issues.map((i) => i.code))].slice(0, 30),
    droppedPaths: [...new Set(issues.map((i) => i.path))].slice(0, 40),
    direction,
  };
}

interface Prepared {
  readonly base: {
    readonly kind: IntroKind;
    readonly targetWords: number;
    readonly roles: ReturnType<typeof rolesToSend>;
    readonly posting: { title: string; company: string | null } | null;
    readonly terms: string[];
    readonly words: string[];
    readonly voice: { styleHints: string[]; bannedPhrases: string[] };
  };
  readonly facts: CitableFact[];
  readonly bannedPhrases: readonly string[];
  readonly allowedEntities: string[];
}

function prepare(kind: IntroKind, inputs: IntroInputs, words: readonly string[]): Prepared | null {
  const roles = rolesToSend(inputs);
  if (roles.length === 0) return null;
  const sent = new Set(roles.flatMap((r) => r.facts.map((f) => f.id)));
  const voice = buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases);
  const terms = postingTermsFrom(inputs.posting?.requirements ?? []).slice(
    0,
    INTRO_ROUTE_LIMITS.postingTerms,
  );
  const posting =
    inputs.posting === null
      ? null
      : { title: inputs.posting.title.slice(0, 200), company: inputs.posting.company };
  const names = (p: { title: string; company: string | null }): string[] =>
    p.company === null ? [p.title] : [p.title, p.company];
  return {
    base: {
      kind,
      targetWords: targetWordsFor(kind),
      roles,
      posting,
      terms,
      words: [...words],
      voice: {
        styleHints: voice.styleHints.slice(0, 8),
        bannedPhrases: voice.bannedPhrases.slice(0, 120),
      },
    },
    facts: inputs.facts.filter((f) => sent.has(f.id)),
    bannedPhrases: voice.bannedPhrases,
    allowedEntities: [
      ...roles.flatMap((r) => [r.title, ...(r.employer === null ? [] : [r.employer])]),
      ...(posting === null ? [] : names(posting)),
    ],
  };
}

/** The model part: pure over what was loaded. Exported for tests. */
export async function draftIntro(
  gateway: Gateway,
  userId: string,
  kind: IntroKind,
  inputs: IntroInputs,
  words: readonly string[],
): Promise<IntroOutcome> {
  if (NEEDS_WORDS.includes(kind) && words.length === 0)
    return { status: 'refused', reason: 'needs_own_words' };
  const prep = prepare(kind, inputs, words);
  if (prep === null) return { status: 'refused', reason: 'no_facts' };
  let retry: ReturnType<typeof retryOf> | null = null;
  let best: CheckedIntro | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let output;
    try {
      ({ output } = await gateway.run(introAnswer, { userId }, { ...prep.base, retry }));
    } catch (err) {
      if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable'))
        return { status: 'refused', reason: 'over_budget' };
      if (isLlmError(err)) return { status: 'refused', reason: 'failed' };
      throw err;
    }
    if (output.declined === 'needs_own_words')
      return { status: 'refused', reason: 'needs_own_words' };
    if (output.declined !== null && output.pieces.length === 0)
      return { status: 'refused', reason: 'declined' };
    const checked = checkIntro(
      { kind, pieces: output.pieces },
      {
        facts: prep.facts,
        ownWords: words,
        postingTerms: prep.base.terms,
        bannedPhrases: prep.bannedPhrases,
        allowedEntities: prep.allowedEntities,
      },
    );
    if (checked.pieces.length > 0 && (best === null || checked.lengthOk)) best = checked;
    if (checked.lengthOk && checked.issues.length === 0) break;
    const target = INTRO_TARGET_SECONDS[kind];
    retry = retryOf(
      checked.issues,
      checked.lengthOk ? null : checked.seconds > target ? 'shorter' : 'longer',
    );
  }
  if (best === null) return { status: 'refused', reason: 'failed' };
  return {
    status: best.lengthOk ? 'ready' : 'off_length',
    intro: best,
    promptVersion: introAnswer.prompt.version,
  };
}

async function buildIntro(deps: IntroDeps, req: IntroRequest): Promise<IntroOutcome> {
  return withSpan(
    'coach.intro_answer',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.status === 'refused' ? out.reason : out.status);
      return out;
    },
    { kind: req.kind },
  );
}

async function run(deps: IntroDeps, req: IntroRequest): Promise<IntroOutcome> {
  const words = screenOwnWords(req.ownWords);
  if (words === null) return { status: 'refused', reason: 'words_not_clean' };
  const inputs = await deps.data.withUserTx(req.userId, (tx) =>
    loadIntroInputs(tx, req.userId, req.jobId),
  );
  if (inputs === null) return { status: 'refused', reason: 'not_found' };
  return draftIntro(deps.gateway, req.userId, req.kind, inputs, words);
}

/** The workflow gave up on a request: close it as failed, which clears the person's words. */
export async function closeFailedIntroRequest(
  deps: IntroDeps,
  req: { readonly userId: string; readonly requestId: string },
): Promise<'failed'> {
  await deps.data.withUserTx(req.userId, (tx) => failIntroRequest(tx, req.userId, req.requestId));
  return 'failed';
}

export type IntroRequestOutcome = 'skipped' | 'ready' | 'off_length' | IntroRefusal;

/**
 * Runs one queued request: builds the answer from the words on the row, saves it as a version when
 * it came out, and closes the request, which clears the words. The return value is an enum, so it
 * is safe in a workflow checkpoint.
 */
export async function buildIntroRequest(
  deps: IntroDeps,
  req: { readonly userId: string; readonly requestId: string },
): Promise<IntroRequestOutcome> {
  const queued = await deps.data.withUserTx(req.userId, (tx) =>
    loadQueuedIntroRequest(tx, req.userId, req.requestId),
  );
  if (queued === null) return 'skipped';
  const out = await buildIntro(deps, {
    userId: req.userId,
    kind: queued.kind,
    jobId: queued.jobId,
    ownWords: queued.ownWords,
  });
  const saved = await deps.data.withUserTx(
    req.userId,
    async (tx): Promise<'saved' | 'failed' | 'stale'> => {
      // A second run for the same request waits here, then finds it closed: one version only.
      if (!(await lockQueuedIntroRequest(tx, req.userId, req.requestId))) return 'stale';
      if (out.status === 'refused') {
        await completeIntroRequest(tx, req.userId, req.requestId, {
          status: 'refused',
          refusal: out.reason,
          versionId: null,
        });
        return 'saved';
      }
      let draft;
      try {
        draft = await saveIntroDraft(tx, req.userId, {
          kind: queued.kind,
          profileKey: queued.profileKey,
          pieces: out.intro.pieces,
          promptVersion: out.promptVersion,
        });
      } catch (err) {
        if (!(err instanceof IntroSaveError)) throw err;
        await completeIntroRequest(tx, req.userId, req.requestId, {
          status: 'refused',
          refusal: `save_${err.reason}`,
          versionId: null,
        });
        return 'failed';
      }
      await completeIntroRequest(tx, req.userId, req.requestId, {
        status: out.status,
        refusal: null,
        versionId: draft.id,
      });
      return 'saved';
    },
  );
  if (saved === 'stale') return 'skipped';
  if (saved === 'failed') return 'failed';
  return out.status === 'refused' ? out.reason : out.status;
}
