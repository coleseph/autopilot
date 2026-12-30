/**
 * Answer preparation for one application (T-404 section 2). For every form field: decide
 * (pure), then store a reference, derive a value, compose free text, or record a needs-you
 * outcome. Rows are saved one at a time through `save`, so no model call runs inside a database
 * transaction. S3 values never pass through here: stored answers are references.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import {
  decideAnswer,
  deriveAnswer,
  type CitableFact,
  type DecideInput,
  type Decision,
  type FieldShape,
  type PostingContext,
  type SourceRole,
} from '@autopilot/core';
import { selectFacts } from '@autopilot/core';
import type { ApplicationAnswerRow, RaiseFieldItem } from '@autopilot/db';
import type { Gateway } from '@autopilot/llm-gateway';
import type { AskedField } from '@autopilot/intents';
import { composeFreeText } from './compose.js';

export interface PrepField {
  readonly field: FieldShape;
  readonly intent: DecideInput['intent'];
  readonly resolver: DecideInput['resolver'];
  readonly fits?: DecideInput['fits'];
  /** Normalized question text (lowercase letters, digits, single spaces). */
  readonly normalizedQuestion: string;
  /**
   * T-956 ask once: the person's saved answer to this unmapped question, as intents savedAnswerFor
   * returned it (risk and reach rules applied there). S2: never logged.
   */
  readonly saved?: string;
  /** T-956: the unmapped question as the ask-once store keys it (intents askedFieldOf). */
  readonly asked?: AskedField;
  /**
   * T-956: the risky or S2/S3 intents this unmapped question's wording points at (intents
   * sensitiveIntentsFor). The person may say which one it asks; we never pick one for them.
   */
  readonly choices?: readonly string[];
}

export interface PrepContext {
  readonly roles: readonly SourceRole[];
  /** Only citable facts: verified and not never-use (T-401). */
  readonly facts: readonly CitableFact[];
  readonly userSkills: readonly string[];
  readonly posting: PostingContext | null;
  readonly voice: {
    readonly styleHints: readonly string[];
    readonly bannedPhrases: readonly string[];
  };
  readonly today: Date;
}

export interface PrepDeps {
  readonly gateway: Gateway;
  readonly save: (row: ApplicationAnswerRow) => Promise<void>;
  /** Raises the needs-you queue item for a field the system could not answer (T-410). */
  readonly raise: (item: RaiseFieldItem) => Promise<void>;
}

export interface PrepSummary {
  readonly fields: number;
  readonly stored: number;
  readonly derived: number;
  readonly composed: number;
  readonly needsYou: number;
  readonly skipped: number;
}

export async function prepareAnswers(
  deps: PrepDeps,
  args: {
    readonly userId: string;
    readonly applicationId: string;
    /** Where the preparation came from (T-805): approved answers moved back to review record it. */
    readonly trace: TraceOrigin;
    readonly fields: readonly PrepField[];
    readonly ctx: PrepContext;
  },
): Promise<PrepSummary> {
  const n = { stored: 0, derived: 0, composed: 0, needsYou: 0, skipped: 0 };
  for (const f of args.fields) {
    if (f.saved !== undefined && f.intent === null) {
      n.stored++;
      await deps.save(savedRow(args, f, f.saved));
      continue;
    }
    const decision = decideAnswer({
      field: f.field,
      intent: f.intent,
      resolver: f.resolver,
      ...(f.fits === undefined ? {} : { fits: f.fits }),
    });
    const row = await rowFor(deps, args, f, decision);
    if (row.status === 'needs_you') n.needsYou++;
    else if (decision.kind === 'stored') n.stored++;
    else if (decision.kind === 'derive') n.derived++;
    else if (decision.kind === 'compose_text') n.composed++;
    else n.skipped++;
    await deps.save(row);
    if (row.status === 'needs_you') await deps.raise(needsYouItemFor(args, f, row));
  }
  return { fields: args.fields.length, ...n };
}

/** A row filled from the person's saved answer: their own text, no reference, no facts. */
function savedRow(
  args: { readonly userId: string; readonly applicationId: string; readonly trace: TraceOrigin },
  f: PrepField,
  value: string,
): ApplicationAnswerRow {
  return {
    trace: args.trace,
    userId: args.userId,
    applicationId: args.applicationId,
    fieldSignature: f.field.signature,
    intentKey: null,
    decision: 'stored',
    status: 'ready',
    answerRef: null,
    value,
    factIds: [],
    validatorReport: { source: 'question_answer' },
    promptVersion: null,
  };
}

/** The queue item for a needs-you row: the question, its options and any suggestion to start from. */
export function needsYouItemFor(
  args: { readonly userId: string; readonly applicationId: string; readonly trace: TraceOrigin },
  f: PrepField,
  row: ApplicationAnswerRow,
): RaiseFieldItem {
  const report = row.validatorReport as { reason?: unknown } | null;
  return {
    userId: args.userId,
    applicationId: args.applicationId,
    fieldSignature: f.field.signature,
    intentKey: row.intentKey,
    reason: typeof report?.reason === 'string' ? report.reason : 'missing_answer',
    questionText: f.field.questionText,
    normalizedQuestion: f.normalizedQuestion,
    options: f.field.options ?? [],
    suggestedAnswer: row.value,
    suggestedFactIds: row.factIds,
    ...(f.asked === undefined ? {} : { askedField: f.asked }),
    ...(f.choices === undefined || f.choices.length === 0 || row.intentKey !== null
      ? {}
      : { mappingChoices: f.choices }),
  };
}

async function rowFor(
  deps: PrepDeps,
  args: { userId: string; applicationId: string; trace: TraceOrigin; ctx: PrepContext },
  f: PrepField,
  decision: Decision,
): Promise<ApplicationAnswerRow> {
  const base = {
    trace: args.trace,
    userId: args.userId,
    applicationId: args.applicationId,
    fieldSignature: f.field.signature,
    intentKey: f.intent?.key ?? null,
    answerRef: null,
    value: null,
    factIds: [] as readonly string[],
    promptVersion: null as string | null,
  };
  const needsYou = (reason: string, extra: object = {}): ApplicationAnswerRow => ({
    ...base,
    decision: 'needs_you',
    status: 'needs_you',
    validatorReport: { reason, ...extra },
  });
  switch (decision.kind) {
    case 'stored':
      return {
        ...base,
        decision: 'stored',
        status: 'ready',
        answerRef:
          decision.resolution.kind === 'compose' || decision.resolution.kind === 'needs_you'
            ? null
            : decision.resolution.ref,
        validatorReport: { source: decision.resolution.kind },
      };
    case 'skip_optional':
      return { ...base, decision: 'skip_optional', status: 'ready', validatorReport: {} };
    case 'needs_you':
      return needsYou(decision.reason);
    case 'derive': {
      const d = deriveAnswer(decision.rule, {
        roles: args.ctx.roles,
        facts: args.ctx.facts,
        userSkills: args.ctx.userSkills,
        question: f.normalizedQuestion,
        today: args.ctx.today,
      });
      if (d === null) return needsYou('not_composable', { rule: decision.rule });
      return {
        ...base,
        decision: 'derive',
        status: 'ready',
        value: String(d.value),
        factIds: d.factIds,
        validatorReport: { rule: decision.rule },
      };
    }
    case 'compose_text': {
      const intent = f.intent;
      if (intent === null) return needsYou('unknown_question');
      const terms = args.ctx.posting?.terms ?? [];
      const picked = selectFacts(args.ctx.facts, args.ctx.roles, terms, {
        maxRoles: 5,
        maxFactsPerRole: 4,
      })
        .flatMap((s) => s.facts)
        .slice(0, 12);
      const out = await composeFreeText(deps, {
        userId: args.userId,
        intent,
        questionText: f.field.questionText,
        facts: picked,
        posting: decision.context === 'facts_and_posting' ? args.ctx.posting : null,
        voice: args.ctx.voice,
        limit: decision.limit,
      });
      const report = { issues: out.issues.map((i) => ({ code: i.code, path: i.path })) };
      if (out.kind === 'ready')
        return {
          ...base,
          decision: 'compose_text',
          status: 'ready',
          value: out.text,
          factIds: out.factIds,
          promptVersion: out.promptVersion,
          validatorReport: report,
        };
      return {
        ...needsYou('compose_failed', { ...report, failure: out.failure, attempts: out.attempts }),
        decision: 'compose_text',
        // The suggestion is kept for the needs-you screen (T-410); it never fills the form.
        value: out.suggestion?.text ?? null,
        factIds: out.suggestion?.factIds ?? [],
      };
    }
  }
}
