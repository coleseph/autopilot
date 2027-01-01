import { AppError, type CurrentEmployerBody, type CurrentEmployerView } from '@autopilot/contracts';
import { normalizeCompanyName } from '@autopilot/core';
import {
  findCompanyByKey,
  lockEmployerAnswers,
  readEmployerAnswers,
  replaceEmployerAnswers,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { CurrentEmployerService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

type Stored = Awaited<ReturnType<typeof readEmployerAnswers>>;

/** Keys the person has excluded, as stored. */
function neverKeys(stored: Stored): Set<string> {
  return new Set(
    stored.employers.filter((e) => e.answer === 'never').map((e) => normalizeCompanyName(e.name)),
  );
}

/** True when the new body drops or relaxes any stored `never`. */
function loosens(stored: Stored, body: CurrentEmployerBody): boolean {
  const before = neverKeys(stored);
  if (before.size === 0) return false;
  if (body.none) return true;
  const kept = new Set(
    body.employers.filter((e) => e.answer === 'never').map((e) => normalizeCompanyName(e.name)),
  );
  return [...before].some((k) => !kept.has(k));
}

/** The audit target: counts by answer, never a name (T-998 AC 6). */
function countsOf(body: CurrentEmployerBody): string {
  if (body.none) return 'none:1';
  const n = { never: 0, usual: 0, left: 0 };
  for (const e of body.employers) n[e.answer] += 1;
  return `never:${String(n.never)},usual:${String(n.usual)},left:${String(n.left)}`;
}

const CLIENT_REASON = {
  web: 'client_web',
  ios: 'client_ios',
  android: 'client_android',
} as const;

function viewOf(stored: Stored): CurrentEmployerView {
  return { answered: stored.answered, none: stored.none, employers: stored.employers };
}

/** The current-employer answers (T-998). Each change and its audit row commit in the caller's one transaction. */
export function createCurrentEmployerService(): CurrentEmployerService {
  return {
    async view(tx, userId) {
      return viewOf(await readEmployerAnswers(db(tx), userId));
    },

    async save(tx, userId, body, stepUp) {
      await lockEmployerAnswers(db(tx), userId);
      const stored = await readEmployerAnswers(db(tx), userId);
      const loosening = loosens(stored, body);
      if (loosening && !stepUp) {
        throw new AppError(
          'conflict',
          'Allowing an excluded employer needs a fresh sign-in check',
          [{ path: 'body', code: 'needs_step_up_route' }],
        );
      }
      let rows: {
        name: string;
        nameKey: string;
        answer: 'never' | 'usual' | 'left';
        companyId: string | null;
      }[] = [];
      if (!body.none) {
        rows = body.employers.map((e) => ({
          name: e.name,
          nameKey: normalizeCompanyName(e.name),
          answer: e.answer,
          companyId: null,
        }));
        const keys = rows.map((r) => r.nameKey);
        if (keys.some((k) => k === '') || new Set(keys).size !== keys.length) {
          throw new AppError('invalid_request', 'Each employer is named once', [
            { path: 'body.employers', code: 'duplicate_or_empty' },
          ]);
        }
      }
      // A company record with the same folded name is matched now, so a job at it is found by id later.
      for (const r of rows) r.companyId = await findCompanyByKey(db(tx), r.nameKey);
      await replaceEmployerAnswers(
        db(tx),
        userId,
        body.none ? { kind: 'none' } : { kind: 'employers', rows },
      );
      await writeAudit(db(tx), {
        userId,
        actor: `user:${userId}`,
        action: loosening ? 'employer_answers.loosen' : 'employer_answers.set',
        target: { type: 'employer_answers', id: countsOf(body) },
        reason: CLIENT_REASON[body.client],
      });
      return viewOf(await readEmployerAnswers(db(tx), userId));
    },
  };
}
