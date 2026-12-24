/**
 * Answer preparation for one application (T-408 part 3a-2): the flow that runs T-404's
 * `prepareAnswers` when an application enters review (`awaiting_review`) or manual prep
 * (`manual_prep`), so the extension's fill session has ready `application_answers` rows.
 *
 * 1. In the owner's transaction: the application, its job's stored form schema, the tailoring
 *    inputs (roles, citable facts, skills, voice, posting) and the resolver references.
 * 2. Outside any transaction: field intents (vendor name, mapping cache, then the matcher).
 * 3. `prepareAnswers`, which saves each row and raises each needs-you item in its own short
 *    transaction, and calls the model (through the gateway) only between them.
 *
 * S3 rule (ats-core): a stored S3 answer is referenced only when the field's mapping is exact
 * (vendor field name or a reviewed mapping). Otherwise the field gets no resolver input and
 * becomes needs-you. Nothing here reads or logs an answer value.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import {
  FormSchemaSchema,
  fieldShapeOf,
  normalizeLabel,
  type FormSchema,
} from '@autopilot/ats-core';
import { buildVoiceContext, postingTermsFrom, type PostingContext } from '@autopilot/core';
import {
  PREPARE_STATES,
  loadPrepApplication,
  loadResolverInputs,
  loadTailoringInputs,
  raiseFieldNeedsYou,
  saveApplicationAnswer,
  type DataAccess,
  type IntentResolverRow,
  type TailoringInputs,
} from '@autopilot/db';
import { intentByKey } from '@autopilot/intents';
import type { Gateway } from '@autopilot/llm-gateway';
import { withSpan } from '@autopilot/observability';
import {
  createFieldIntentStore,
  resolveFieldIntents,
  type FieldIntent,
  type QuestionMatcher,
} from '../apply/fields.js';
import { prepareAnswers, type PrepContext, type PrepField, type PrepSummary } from './prepare.js';

export interface PrepareFlowDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
  readonly matcher: QuestionMatcher;
  readonly now?: () => Date;
}

export type PrepareSkipReason = 'not_found' | 'not_ready' | 'no_schema' | 'schema_invalid';

export type PrepareOutcome =
  | ({ readonly status: 'prepared' } & PrepSummary)
  | { readonly status: 'skipped'; readonly reason: PrepareSkipReason };

const READY: ReadonlySet<string> = new Set(PREPARE_STATES);

export async function prepareApplicationAnswers(
  deps: PrepareFlowDeps,
  req: { readonly userId: string; readonly applicationId: string; readonly trace: TraceOrigin },
): Promise<PrepareOutcome> {
  return withSpan(
    'answers.prepare_application',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.status === 'prepared' ? 'prepared' : out.reason);
      if (out.status === 'prepared') span.setAttribute('count', out.fields);
      return out;
    },
    { applicationId: req.applicationId },
  );
}

type Loaded =
  | { readonly skip: PrepareSkipReason }
  | {
      readonly schema: FormSchema;
      readonly inputs: TailoringInputs;
      readonly resolver: Map<string, IntentResolverRow>;
    };

async function load(
  data: DataAccess,
  req: { readonly userId: string; readonly applicationId: string },
): Promise<Loaded> {
  return data.withUserTx(req.userId, async (tx) => {
    const app = await loadPrepApplication(tx, req.userId, req.applicationId);
    if (app === null) return { skip: 'not_found' };
    if (!READY.has(app.state)) return { skip: 'not_ready' };
    if (app.schema === null) return { skip: 'no_schema' };
    const parsed = FormSchemaSchema.safeParse(app.schema);
    if (!parsed.success) return { skip: 'schema_invalid' };
    const inputs = await loadTailoringInputs(tx, req.userId, app.jobId);
    if (inputs === null) return { skip: 'not_found' };
    return {
      schema: parsed.data,
      inputs,
      resolver: await loadResolverInputs(tx, req.userId, app.profileId),
    };
  });
}

async function run(
  deps: PrepareFlowDeps,
  req: { readonly userId: string; readonly applicationId: string; readonly trace: TraceOrigin },
): Promise<PrepareOutcome> {
  const loaded = await load(deps.data, req);
  if ('skip' in loaded) return { status: 'skipped', reason: loaded.skip };
  const store = createFieldIntentStore(deps.data, {
    userId: req.userId,
    traceId: req.trace.traceId,
  });
  const intents = await resolveFieldIntents({ store, matcher: deps.matcher }, loaded.schema);
  const fields = prepFields(loaded.schema, intents, loaded.resolver);
  const summary = await prepareAnswers(
    {
      gateway: deps.gateway,
      save: (row) => deps.data.withUserTx(req.userId, (tx) => saveApplicationAnswer(tx, row)),
      raise: async (item) => {
        await deps.data.withUserTx(req.userId, (tx) => raiseFieldNeedsYou(tx, item));
      },
    },
    {
      userId: req.userId,
      applicationId: req.applicationId,
      trace: req.trace,
      fields,
      ctx: prepContext(loaded.inputs, (deps.now ?? (() => new Date()))()),
    },
  );
  return { status: 'prepared', ...summary };
}

/** One PrepField per supported form field, with the S3 rule applied to its resolver input. */
export function prepFields(
  schema: FormSchema,
  intents: readonly FieldIntent[],
  resolver: ReadonlyMap<string, IntentResolverRow>,
): PrepField[] {
  const bySignature = new Map(intents.map((i) => [i.signature, i]));
  return schema.fields.map((field) => {
    const shape = fieldShapeOf(field);
    const normalizedQuestion = normalizeLabel(shape.questionText);
    const fi = bySignature.get(field.signature);
    const row = fi?.intentKey == null ? undefined : resolver.get(fi.intentKey);
    if (fi === undefined || row === undefined)
      return { field: shape, intent: null, resolver: {}, normalizedQuestion };
    // An intent missing from the taxonomy is asked every time (fail closed).
    const reuse = intentByKey(row.info.key)?.reuse ?? 'per_company';
    const { info, ...refs } = row;
    const s3Blocked = info.sensitivity === 'S3' && !fi.exact;
    return {
      field: shape,
      intent: { ...info, reuse },
      resolver: s3Blocked ? {} : refs,
      normalizedQuestion,
    };
  });
}

/** Posting context for composition: null without a company name (nothing to tailor to). */
export function prepContext(inputs: TailoringInputs, today: Date): PrepContext {
  const terms = postingTermsFrom(inputs.posting.requirements);
  const company = inputs.posting.company?.trim() ?? '';
  const posting: PostingContext | null =
    company === ''
      ? null
      : { company, title: inputs.posting.title, summary: '', terms: terms.slice(0, 30) };
  const voice = buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases);
  return {
    roles: inputs.roles,
    facts: inputs.facts,
    userSkills: inputs.skills,
    posting,
    voice: {
      styleHints: voice.styleHints.slice(0, 8),
      bannedPhrases: voice.bannedPhrases.slice(0, 120),
    },
    today,
  };
}
