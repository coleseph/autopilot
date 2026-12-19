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
import { currentTraceId, injectCarrier } from '@autopilot/observability';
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
    case 'cannot_save':
      return new AppError('invalid_request', 'This answer cannot be saved for reuse', [
        { path: 'save', code: 'cannot_save' },
      ]);
  }
}

export function createNeedsYouService(opts: { answers: AnswersService }): NeedsYouService {
  return {
    owns: (tx, _userId, itemId) => needsYouItemExists(db(tx), itemId),

    async list(tx, _userId, page): Promise<NeedsYouItem[]> {
      const items = await listOpenNeedsYou(db(tx), page.limit + 1, page.offset);
      return items.map((i) => ({
        ...i,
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
          trace: { traceId: currentTraceId(), carrier: injectCarrier() },
          resolution,
        });
        if (out.intentKey !== null && resolution.action === 'answer')
          await opts.answers.put(tx, userId, out.intentKey, resolution.text);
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
