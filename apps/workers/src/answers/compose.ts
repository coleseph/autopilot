/**
 * Free-text composition (T-404 section 6). One gateway call, validated by the pure
 * `checkComposedAnswer`; on failure one retry that carries only issue codes and paths (never the
 * rejected text), then a needs-you outcome with the best passing sentences as a suggestion.
 * Nothing leaves this function unless it passed the provenance checks.
 */
import {
  checkComposedAnswer,
  kindLabel,
  RiskyComposeError,
  type CitableFact,
  type ComposeResult,
  type ComposedSentence,
  type LengthLimit,
  type PostingContext,
  type ProvenanceIssue,
} from '@autopilot/core';
import {
  answerFreeText,
  COMPOSABLE_INTENTS,
  isLlmError,
  type Gateway,
} from '@autopilot/llm-gateway';

export interface ComposeInput {
  readonly userId: string;
  readonly intent: { readonly key: string; readonly risk: string; readonly sensitivity: string };
  readonly questionText: string;
  readonly facts: readonly CitableFact[];
  /** Null when the policy context is `facts`. */
  readonly posting: PostingContext | null;
  readonly voice: {
    readonly styleHints: readonly string[];
    readonly bannedPhrases: readonly string[];
  };
  readonly limit: LengthLimit;
}

export type ComposeOutcome =
  | {
      readonly kind: 'ready';
      readonly text: string;
      readonly factIds: readonly string[];
      readonly issues: readonly ProvenanceIssue[];
      readonly promptVersion: string;
      readonly attempts: number;
    }
  | {
      readonly kind: 'needs_you';
      readonly reason: 'compose_failed';
      readonly failure: string;
      /** Passing sentences the user can finish; never put in the form. */
      readonly suggestion: Suggestion | null;
      readonly issues: readonly ProvenanceIssue[];
      readonly attempts: number;
    };

const MAX_FACTS = 12;

/** AC 1, layer 3: runs before anything is sent to the gateway. */
export function assertComposable(intent: ComposeInput['intent']): void {
  const known = (COMPOSABLE_INTENTS as readonly string[]).includes(intent.key);
  if (intent.risk !== 'standard' || intent.sensitivity !== 'S1' || !known)
    throw new RiskyComposeError(intent.key);
}

export interface Suggestion {
  readonly text: string;
  readonly factIds: readonly string[];
}

function suggestion(passing: readonly ComposedSentence[]): Suggestion | null {
  const exp = passing.filter((s) => s.kind === 'experience');
  if (exp.length === 0) return null;
  return {
    text: passing.map((s) => s.text.trim()).join(' '),
    factIds: [...new Set(exp.flatMap((s) => s.factIds))],
  };
}

type Last = { result: ComposeResult; issues: ProvenanceIssue[] } | null;

/** Nothing usable came back: the person gets what did pass as a suggestion, and the issues. */
function failed(failure: string, last: Last, attempts: number): ComposeOutcome {
  return {
    kind: 'needs_you',
    reason: 'compose_failed',
    failure,
    suggestion: last ? suggestion(last.result.passing) : null,
    issues: last?.issues ?? [],
    attempts,
  };
}

function modelInput(
  input: ComposeInput,
  facts: readonly CitableFact[],
  retry: { issueCodes: string[]; droppedPaths: string[] } | null,
) {
  return {
    question: input.questionText.slice(0, 1_000),
    intent: input.intent.key,
    facts: facts.map((f) => ({ id: f.id, text: f.text, ...kindLabel(f) })),
    posting: input.posting,
    voice: {
      styleHints: input.voice.styleHints.slice(0, 8),
      bannedPhrases: input.voice.bannedPhrases.slice(0, 100),
    },
    limit: input.limit,
    retry,
  };
}

export async function composeFreeText(
  deps: { readonly gateway: Gateway },
  input: ComposeInput,
): Promise<ComposeOutcome> {
  assertComposable(input.intent);
  const facts = input.facts.slice(0, MAX_FACTS);
  if (facts.length === 0)
    return {
      kind: 'needs_you',
      reason: 'compose_failed',
      failure: 'no_facts',
      suggestion: null,
      issues: [],
      attempts: 0,
    };

  const ctx = {
    facts,
    posting: input.posting,
    bannedPhrases: input.voice.bannedPhrases,
    limit: input.limit,
  };
  let attempts = 0;
  let retry: { issueCodes: string[]; droppedPaths: string[] } | null = null;
  let last: { result: ComposeResult; issues: ProvenanceIssue[] } | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    attempts = attempt;
    let run;
    try {
      run = await deps.gateway.run(
        answerFreeText,
        { userId: input.userId },
        modelInput(input, facts, retry),
      );
    } catch (err) {
      if (isLlmError(err)) return failed(err.code, last, attempt);
      throw err;
    }
    const out = run.output;
    const result = checkComposedAnswer(out.sentences, out.declined !== null, ctx);
    if (result.ok)
      return {
        kind: 'ready',
        text: result.text,
        factIds: result.factIds,
        issues: result.issues,
        promptVersion: run.promptVersion,
        attempts: attempt,
      };
    last = { result, issues: [...result.issues] };
    // The retry sees codes and paths only: rejected text never re-enters a prompt.
    retry = {
      issueCodes: [...new Set(result.issues.map((i) => i.code))].slice(0, 30),
      droppedPaths: result.dropped.filter((p) => p.startsWith('sentences[')).slice(0, 12),
    };
    if (out.declined !== null) break;
  }
  return failed(last?.result.failure ?? 'unknown', last, attempts);
}
