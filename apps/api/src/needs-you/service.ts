/**
 * Needs-you queue service (T-410). Resolving an item and, when asked, saving the answer to the bank
 * happen in one transaction: a refused bank write (an S3 intent, a bad yes/no value) rolls the
 * resolution back too. The state change itself is made by @autopilot/db through applyTransition
 * or by the waiting workflow, never here.
 */
import { AppError, type NeedsYouItem } from '@autopilot/contracts';
import {
  listOpenNeedsYou,
  needsYouItemExists,
  NeedsYouConflictError,
  resolveNeedsYouItem,
  type NeedsYouAction as DbAction,
  type Tx,
} from '@autopilot/db';
import {
  AskedFieldSchema,
  confirmMapping,
  intentByKey,
  saveQuestionAnswer,
} from '@autopilot/intents';
import { currentOrigin } from '@autopilot/observability';
import type { AnswersService } from '../answers/types';
import type { UserTx } from '../deps';
import type { NeedsYouService, ResolveBody } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

function toAction(body: ResolveBody): DbAction {
  if (body.action === 'answer') {
    if (body.text === undefined)
      throw new AppError('invalid_request', 'An answer needs text', [
        { path: 'text', code: 'required' },
      ]);
    return { action: 'answer', text: body.text, save: body.save === true };
  }
  if (body.action === 'confirm_mapping') {
    if (body.intentKey === undefined)
      throw new AppError('invalid_request', 'Say which question this is', [
        { path: 'intentKey', code: 'required' },
      ]);
    return { action: 'confirm_mapping', intentKey: body.intentKey };
  }
  return { action: body.action };
}

function conflict(err: NeedsYouConflictError): AppError {
  switch (err.code) {
    case 'not_found':
      return new AppError('not_found', 'Not found');
    case 'already_resolved':
      return new AppError('conflict', 'This item is already resolved');
    case 'wrong_kind':
      return new AppError('invalid_request', 'This action does not fit this item', [
        { path: 'action', code: 'wrong_kind' },
      ]);
    case 'sensitive_answer':
      return new AppError(
        'invalid_request',
        'Answer this on the self-ID screen; it is stored encrypted there',
        [{ path: 'action', code: 'sensitive_answer' }],
      );
    case 'not_offered':
      return new AppError('invalid_request', 'That is not one of the choices for this question', [
        { path: 'intentKey', code: 'not_offered' },
      ]);
    case 'cannot_save':
      return new AppError('invalid_request', 'This answer cannot be saved for reuse', [
        { path: 'save', code: 'cannot_save' },
      ]);
  }
}

/**
 * T-956 ask once: the answer to a plain question, saved through the intents store under the key
 * the worker stored with the item. A refusal rolls the whole resolve back (the caller's tx).
 */
async function saveQuestion(
  tx: UserTx,
  userId: string,
  q: { readonly askedField: unknown; readonly companyId: string },
  text: string,
  reuseEverywhere: boolean | undefined,
): Promise<void> {
  const field = AskedFieldSchema.safeParse(q.askedField);
  if (!field.success) throw conflict(new NeedsYouConflictError('cannot_save'));
  const verdict = await saveQuestionAnswer(db(tx), {
    userId,
    field: field.data,
    intentKey: null,
    value: text,
    companyId: q.companyId,
    reuseEverywhere: reuseEverywhere === true,
    now: new Date(),
  });
  if (verdict.kind !== 'save') throw conflict(new NeedsYouConflictError('cannot_save'));
}

/**
 * T-956 ask once: the person said which intent a plain question asks. Written through the intents
 * store, the only writer of what a person confirmed about a question; a refusal rolls the resolve back.
 */
async function saveMapping(
  tx: UserTx,
  userId: string,
  m: { readonly askedField: unknown; readonly intentKey: string },
): Promise<void> {
  const field = AskedFieldSchema.safeParse(m.askedField);
  if (!field.success) throw conflict(new NeedsYouConflictError('not_offered'));
  const saved = await confirmMapping(db(tx), userId, field.data, m.intentKey, new Date());
  if (!saved) throw conflict(new NeedsYouConflictError('not_offered'));
}

/** Words for the offered intents; one the taxonomy no longer has is not offered. */
function choicesWithLabels(keys: readonly string[]): { intentKey: string; label: string }[] {
  return keys.flatMap((intentKey) => {
    const def = intentByKey(intentKey);
    return def === undefined ? [] : [{ intentKey, label: def.label }];
  });
}

export function createNeedsYouService(opts: { answers: AnswersService }): NeedsYouService {
  return {
    owns: (tx, _userId, itemId) => needsYouItemExists(db(tx), itemId),

    async list(tx, _userId, page): Promise<NeedsYouItem[]> {
      const items = await listOpenNeedsYou(db(tx), page.limit + 1, page.offset);
      return items.map(({ mappingChoices, ...i }) => ({
        ...i,
        ...(mappingChoices.length === 0
          ? {}
          : { mappingChoices: choicesWithLabels(mappingChoices) }),
        options: [...i.options],
        createdAt: i.createdAt.toISOString(),
        suggestion:
          i.suggestion === null
            ? null
            : { text: i.suggestion.text, facts: [...i.suggestion.facts] },
      }));
    },

    async resolve(tx, userId, itemId, body) {
      const resolution = toAction(body);
      try {
        const out = await resolveNeedsYouItem(db(tx), {
          itemId,
          actor: `user:${userId}`,
          trace: currentOrigin(),
          resolution,
        });
        if (out.intentKey !== null && resolution.action === 'answer')
          await opts.answers.put(tx, userId, out.intentKey, resolution.text);
        if (out.question !== null && resolution.action === 'answer')
          await saveQuestion(tx, userId, out.question, resolution.text, body.reuseEverywhere);
        if (out.mapping !== null) await saveMapping(tx, userId, out.mapping);
        return {
          itemId: out.itemId,
          applicationId: out.applicationId,
          resolution: out.kind,
          outcome: out.outcome,
        };
      } catch (err) {
        if (err instanceof NeedsYouConflictError) throw conflict(err);
        throw err;
      }
    },
  };
}
