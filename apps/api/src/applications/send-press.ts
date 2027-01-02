/**
 * Press Send in our app (T-1011 part 1, ADR-0042): the view of what a press would cover, and the
 * press itself. Both run in the caller's user transaction.
 *
 * The press is tied to the screen by `viewHash`: a SHA-256 over the application, the draft version,
 * the stored form, the fingerprint of every input the fill reads and each statement's own hash. The
 * press recomputes it under the application row lock; any difference refuses with `view_changed`
 * and stores nothing. The `approve` transition then stores the same input fingerprint on the
 * application, and the press row copies it, so the press and the approval name one version.
 *
 * Part 1 only stores the press. Nothing sends on it until the runner takes pressed applications
 * (part 3), which checks all of this again at the click.
 */
import { FormSchemaSchema, isFixtureHost, type FormSchema } from '@autopilot/ats-core';
import { AppError, type SendStatement, type SendView } from '@autopilot/contracts';
import { pressOffer, sha256Hex, type PressRefusal } from '@autopilot/core';
import {
  eventWithClientKey,
  insertPress,
  latestPress,
  loadApplicationEmployerVerdict,
  loadAutoApplication,
  loadPlacementFacts,
  loadPressInputs,
  lockReviewTarget,
  openNeedsYouRefs,
  type PressInputs,
  type Tx,
} from '@autopilot/db';
import { certifiesApplication, hasCertificationWords, sendTermsFor } from '@autopilot/intents';
import { writeAudit } from '@autopilot/observability';
import { reviewApprove } from './review-actions';

export interface SendPressDeps {
  /** The T-959 switch for the runner route and the signed-in person of `tx`. */
  runnerOpen(tx: Tx, ats: string): Promise<boolean>;
  /** The kill switch for automatic sending. */
  autoKilled(tx: Tx): Promise<boolean>;
  /** Local and test only: the fixture hosts count as hiring systems. */
  readonly allowFixtureHosts: boolean;
  readonly now?: () => Date;
}

/** Any error reads as the safe answer. */
async function orElse<T>(read: () => Promise<T>, safe: T): Promise<T> {
  try {
    return await read();
  } catch {
    return safe;
  }
}

const utcDayStart = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

function statementOf(field: FormSchema['fields'][number]): SendStatement {
  const text = [field.label, field.description ?? ''].filter((t) => t !== '').join('\n\n');
  const options = field.options.map((o) => o.label);
  return {
    key: sha256Hex(field.signature),
    text,
    options,
    hash: sha256Hex(JSON.stringify([text, options])),
  };
}

interface FormRead {
  readonly usable: boolean;
  readonly statements: readonly SendStatement[];
  /** A question no intent matched reads like a certification: no press covers it. */
  readonly unmatchedCertification: boolean;
}

/** Sorts the stored form's fields into statements to certify and everything else. */
function readForm(schema: FormSchema | null, inputs: PressInputs): FormRead {
  if (schema === null || inputs.fields.length === 0 || schema.fields.length > 500)
    return { usable: false, statements: [], unmatchedCertification: false };
  const bySignature = new Map(inputs.fields.map((f) => [f.signature, f]));
  const statements: SendStatement[] = [];
  let usable = true;
  let unmatchedCertification = false;
  for (const field of schema.fields) {
    const row = bySignature.get(field.signature);
    if (row?.answered !== true) usable = false;
    else if (row.intent !== null && certifiesApplication(row.intent))
      statements.push(statementOf(field));
    else if (row.intent === null && hasCertificationWords(field.label))
      unmatchedCertification = true;
  }
  statements.sort((a, b) => a.key.localeCompare(b.key));
  return { usable: usable && statements.length <= 20, statements, unmatchedCertification };
}

interface Built {
  readonly view: SendView;
  readonly formSchemaId: string | null;
}

async function terms(
  tx: Tx,
  userId: string,
  applicationId: string,
  target: { system: string; applyUrl: string | null },
  deps: SendPressDeps,
  now: Date,
): Promise<'auto_allowed' | 'one_click' | 'manual' | null> {
  const facts = await orElse(
    () => loadPlacementFacts(tx, userId, applicationId, utcDayStart(now)),
    null,
  );
  if (facts === null) return null;
  return orElse(
    () =>
      sendTermsFor(tx, { ...target, boardSlug: facts.boardSlug }, now, {
        allowFixtureHosts: deps.allowFixtureHosts,
      }),
    null,
  );
}

function fixtureRefused(url: string | null, deps: SendPressDeps): boolean {
  if (url === null) return true;
  try {
    return isFixtureHost(new URL(url)) && !deps.allowFixtureHosts;
  } catch {
    return true;
  }
}

/** Names exactly one screen: the application, its draft and form, every fill input, each statement. */
function hashOf(
  applicationId: string,
  formSchemaId: string | null,
  inputs: PressInputs,
  form: FormRead,
): string {
  return sha256Hex(
    JSON.stringify({
      application: applicationId,
      draft: inputs.draftVersion,
      form: formSchemaId,
      inputs: inputs.inputsHex,
      statements: form.statements.map((s) => [s.key, s.hash]),
    }),
  );
}

async function build(
  tx: Tx,
  userId: string,
  applicationId: string,
  deps: SendPressDeps,
): Promise<Built | null> {
  const now = (deps.now ?? (() => new Date()))();
  const app = await loadAutoApplication(tx, userId, applicationId);
  const inputs = await loadPressInputs(tx, userId, applicationId);
  if (app === null || inputs === null) return null;
  const parsed = FormSchemaSchema.safeParse(app.schema);
  const schema = parsed.success && !app.formBeingRead ? parsed.data : null;
  const ats = schema?.ats ?? '';
  const form = readForm(schema, inputs);
  const offer = pressOffer({
    state: app.state,
    ats,
    killed: await orElse(() => deps.autoKilled(tx), true),
    runnerOpen: await orElse(() => deps.runnerOpen(tx, ats), false),
    terms: await terms(tx, userId, applicationId, { system: ats, applyUrl: app.url }, deps, now),
    formUsable:
      form.usable &&
      app.formSchemaId !== null &&
      inputs.draftVersion !== null &&
      !app.roleSent &&
      !fixtureRefused(app.url, deps),
    openQuestions: (await openNeedsYouRefs(tx, applicationId)).length,
    employerConfirmNeeded: await orElse(async () => {
      const verdict = await loadApplicationEmployerVerdict(tx, userId, applicationId);
      return verdict === 'never' || verdict === 'uncertain';
    }, true),
    placementReasons: form.unmatchedCertification
      ? [...inputs.placementReasons, 'unmatched_certification']
      : [...inputs.placementReasons],
  });
  const pressed = await latestPress(tx, applicationId);
  const stands =
    pressed !== null &&
    (pressed.status === 'consumed' || (pressed.status === 'pending' && app.state === 'approved'));
  return {
    formSchemaId: app.formSchemaId,
    view: {
      offered: offer.offered,
      refusal: offer.refusal,
      draftVersion: inputs.draftVersion,
      statements: offer.offered ? [...form.statements] : [],
      viewHash: offer.offered ? hashOf(applicationId, app.formSchemaId, inputs, form) : null,
      press: stands
        ? {
            status: pressed.status,
            pressedAt: pressed.pressedAt.toISOString(),
          }
        : null,
    },
  };
}

export async function sendView(
  tx: Tx,
  userId: string,
  applicationId: string,
  deps: SendPressDeps,
): Promise<SendView | null> {
  return (await build(tx, userId, applicationId, deps))?.view ?? null;
}

const refuse = (code: PressRefusal | 'view_changed' | 'statement_not_agreed' | 'already_sent') =>
  new AppError('conflict', 'Send is not available for this application as it stands', [
    { path: 'send', code },
  ]);

export interface SendPressInput {
  readonly clientKey: string;
  readonly draftVersion: number;
  readonly viewHash: string;
  readonly statements: readonly { key: string; hash: string; agreed: true }[];
  readonly approveCoverTemplate?: boolean | undefined;
  readonly client: 'web' | 'mobile';
}

/** Every statement on the screen, each agreed to, and nothing else. */
function allAgreed(shown: readonly SendStatement[], given: SendPressInput['statements']): boolean {
  if (shown.length !== given.length) return false;
  const agreed = new Map(given.map((g) => [g.key, g]));
  return (
    agreed.size === given.length &&
    shown.every((s) => {
      const g = agreed.get(s.key);
      return g?.agreed === true && g.hash === s.hash;
    })
  );
}

export async function sendPress(
  tx: Tx,
  userId: string,
  applicationId: string,
  input: SendPressInput,
  deps: SendPressDeps,
): Promise<{ state: 'approved'; pressedAt: string }> {
  // The row lock every review action takes: two presses at once run one after the other.
  if ((await lockReviewTarget(tx, applicationId)) === null)
    throw new AppError('not_found', 'application not found');
  const keyed = await eventWithClientKey(tx, applicationId, input.clientKey);
  if (keyed !== null) {
    const stored = await latestPress(tx, applicationId);
    // The same key again answers the stored press and writes nothing; any other use of it is refused.
    if (keyed.event !== 'approve' || keyed.actor !== `user:${userId}` || stored === null)
      throw new AppError('conflict', 'This request key was already used for another action', [
        { path: 'clientKey', code: 'client_key_reused' },
      ]);
    if (stored.viewHash !== input.viewHash) throw refuse('view_changed');
    return { state: 'approved', pressedAt: stored.pressedAt.toISOString() };
  }
  const built = await build(tx, userId, applicationId, deps);
  if (built === null) throw new AppError('not_found', 'application not found');
  const { view } = built;
  if (!view.offered) throw refuse(view.refusal ?? 'invalid');
  if (view.viewHash !== input.viewHash || view.draftVersion !== input.draftVersion)
    throw refuse('view_changed');
  if (!allAgreed(view.statements, input.statements)) throw refuse('statement_not_agreed');

  // The existing approval, with all its own checks and its audit row.
  await reviewApprove(tx, userId, applicationId, {
    clientKey: input.clientKey,
    draftVersion: input.draftVersion,
    approveCoverTemplate: input.approveCoverTemplate,
  });
  const press = await insertPress(tx, {
    userId,
    applicationId,
    client: input.client,
    draftVersion: input.draftVersion,
    formSchemaId: built.formSchemaId ?? '',
    viewHash: input.viewHash,
    statements: view.statements,
  });
  if (press === null) throw refuse('already_sent');
  await writeAudit(tx, {
    userId,
    actor: `user:${userId}`,
    action: 'application.send_press',
    target: { type: 'application', id: applicationId },
  });
  return { state: 'approved', pressedAt: press.pressedAt.toISOString() };
}
