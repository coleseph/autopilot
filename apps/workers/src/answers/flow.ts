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
  typedAnswerSignatures,
  type DataAccess,
  type IntentResolverRow,
  type TailoringInputs,
  type Tx,
} from '@autopilot/db';
import {
  askedFieldOf,
  confirmedMappings,
  intentByKey,
  keyOf,
  savedAnswerFor,
  sensitiveIntentsFor,
} from '@autopilot/intents';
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

export type PrepareSkipReason =
  | 'not_found'
  | 'not_ready'
  /** T-821 D8: the crawl is still reading this job's form (or its last read ended without one). */
  | 'form_being_read'
  | 'no_schema'
  | 'schema_invalid'
  /** The preparation threw after its retries; the workflow logged it and placed for review. */
  | 'failed';

export type PrepareOutcome =
  | ({ readonly status: 'prepared' } & PrepSummary)
  | { readonly status: 'skipped'; readonly reason: PrepareSkipReason };

/**
 * T-956 part 4: answers are also prepared while the application is `drafted`, before it is placed,
 * so the placement knows which questions only the person can answer.
 */
const READY: ReadonlySet<string> = new Set([...PREPARE_STATES, 'drafted']);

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
      readonly companyId: string | null;
      readonly inputs: TailoringInputs;
      readonly resolver: Map<string, IntentResolverRow>;
      /** Fields the person answered in their own words for this application: left as they are. */
      readonly typed: ReadonlySet<string>;
    };

async function load(
  data: DataAccess,
  req: { readonly userId: string; readonly applicationId: string },
): Promise<Loaded> {
  return data.withUserTx(req.userId, async (tx) => {
    const app = await loadPrepApplication(tx, req.userId, req.applicationId);
    if (app === null) return { skip: 'not_found' };
    if (!READY.has(app.state)) return { skip: 'not_ready' };
    if (app.formBeingRead) return { skip: 'form_being_read' };
    if (app.schema === null) return { skip: 'no_schema' };
    const parsed = FormSchemaSchema.safeParse(app.schema);
    if (!parsed.success) return { skip: 'schema_invalid' };
    const inputs = await loadTailoringInputs(tx, req.userId, app.jobId);
    if (inputs === null) return { skip: 'not_found' };
    return {
      schema: parsed.data,
      companyId: app.companyId,
      inputs,
      resolver: await loadResolverInputs(tx, req.userId, app.profileId),
      typed: await typedAnswerSignatures(tx, req.applicationId),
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
    trace: req.trace,
  });
  const matched = await resolveFieldIntents({ store, matcher: deps.matcher }, loaded.schema);
  const { intents, saved } = await deps.data.withUserTx(req.userId, (tx) =>
    askedOnce(tx, loaded.schema, matched, loaded.companyId),
  );
  // T-956: a question the person already answered for this application is not decided again, so
  // a new preparation never asks it twice.
  const fields = prepFields(loaded.schema, intents, loaded.resolver, saved).filter(
    (f) => !loaded.typed.has(f.field.signature),
  );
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

/**
 * T-956 ask once, in the owner's transaction (RLS):
 * - a question the person said asks a given intent takes that intent, unless the vendor's field name
 *   or a reviewed mapping already fixes it (exact). A confirmed mapping is trusted, never exact, so
 *   it never unlocks an S3 answer (the S3 rule in prepFields);
 * - a question still without an intent takes the person's saved answer, when savedAnswerFor gives
 *   one for this employer (the risk and reach rules live there).
 */
export async function askedOnce(
  tx: Tx,
  schema: FormSchema,
  matched: readonly FieldIntent[],
  companyId: string | null,
): Promise<{ intents: FieldIntent[]; saved: Map<string, string> }> {
  // A field the form marks S3 is never keyed: no saved answer, no confirmed mapping (S3 rule).
  const asked = new Map(
    schema.fields
      .filter((f) => f.sensitivity !== 'S3')
      .map((f) => [f.signature, askedFieldOf(schema, f)]),
  );
  const confirmed = await confirmedMappings(tx, [...asked.values()]);
  const intents = matched.map((fi): FieldIntent => {
    const field = asked.get(fi.signature);
    if (fi.exact || field === undefined) return fi;
    const intentKey = confirmed.get(keyOf(field));
    if (intentKey === undefined) return fi;
    return { ...fi, intentKey, method: 'confirmed', confidence: 1, exact: false, trust: 'trusted' };
  });
  const saved = new Map<string, string>();
  if (companyId === null) return { intents, saved };
  for (const fi of intents) {
    const field = asked.get(fi.signature);
    if (fi.intentKey !== null || field === undefined) continue;
    const value = await savedAnswerFor(tx, field, companyId);
    if (value !== null) saved.set(fi.signature, value);
  }
  return { intents, saved };
}

/** One PrepField per supported form field, with the S3 rule applied to its resolver input. */
export function prepFields(
  schema: FormSchema,
  intents: readonly FieldIntent[],
  resolver: ReadonlyMap<string, IntentResolverRow>,
  saved: ReadonlyMap<string, string> = new Map(),
): PrepField[] {
  const bySignature = new Map(intents.map((i) => [i.signature, i]));
  return schema.fields.map((field) => {
    const shape = fieldShapeOf(field);
    const normalizedQuestion = normalizeLabel(shape.questionText);
    const fi = bySignature.get(field.signature);
    const row = fi?.intentKey == null ? undefined : resolver.get(fi.intentKey);
    if (fi === undefined || row === undefined) {
      // S3 form fields get no ask-once key, so their answers are never saved as S2 text.
      const keyed = field.sensitivity !== 'S3';
      const plain = keyed && fi?.intentKey == null;
      const answer = plain ? saved.get(field.signature) : undefined;
      return {
        field: shape,
        intent: null,
        resolver: {},
        normalizedQuestion,
        ...(keyed ? { asked: askedFieldOf(schema, field) } : {}),
        ...(answer === undefined ? {} : { saved: answer }),
        ...(plain ? { choices: sensitiveIntentsFor(field.label) } : {}),
      };
    }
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
