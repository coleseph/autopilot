/**
 * Introduction answers (T-846). The API never calls a model: a request is a row plus an outbox row
 * naming it, and the worker builds the answer. The person's words pass the S3 screen here, before
 * they are stored, and again in the worker before any model call. A refusal is one fixed sentence
 * that does not say which words or why (security ruling 2026-12-31).
 */
import { editTextIsClean, screenOwnWords, spokenSeconds } from '@autopilot/core';
import {
  AppError,
  IntroRefusal,
  type IntroRequestView,
  type IntroVersionView,
} from '@autopilot/contracts';
import {
  INTRO_VERSIONS_PER_PROFILE,
  IntroSaveError,
  auditIntroAction,
  createIntroRequest,
  deleteIntroVersion,
  dismissIntroRequest,
  enqueueIntroAnswer,
  introVersionOwned,
  listIntroRequests,
  listIntroVersions,
  saveIntroEdit,
  type IntroRequestRow,
  type IntroVersionRow,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { IntroAnswersService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

export const WORDS_REFUSED = 'Please say that another way and try again.';

function versionView(v: IntroVersionRow): IntroVersionView {
  return {
    id: v.id,
    kind: v.kind,
    profileKey: v.profileKey,
    pieces: v.pieces.map((p) => ({ text: p.text, own: p.own === true })),
    text: v.spokenText,
    seconds: v.seconds,
    edited: v.edited,
    createdAt: v.createdAt,
  };
}

function requestView(r: IntroRequestRow): IntroRequestView {
  const refusal = IntroRefusal.safeParse(r.refusal);
  return {
    id: r.id,
    kind: r.kind,
    profileKey: r.profileKey,
    status: r.status,
    refusal: refusal.success ? refusal.data : null,
    versionId: r.versionId,
    createdAt: r.createdAt,
  };
}

async function requestDraft(
  tx: UserTx,
  userId: string,
  body: Parameters<IntroAnswersService['request']>[2],
): Promise<IntroRequestView> {
  const words = screenOwnWords(body.ownWords);
  if (words === null) throw new AppError('invalid_request', WORDS_REFUSED);
  const row = await createIntroRequest(db(tx), userId, {
    kind: body.kind,
    profileKey: body.profileKey,
    jobId: body.jobId ?? null,
    ownWords: words,
  });
  if (row === null)
    throw new AppError('rate_limited', 'Wait for your other drafts to finish first');
  const trace = currentOrigin();
  // Exactly one outbox row per request, in this transaction (W2's condition).
  await enqueueIntroAnswer(db(tx), userId, row.id, trace);
  await auditIntroAction(db(tx), userId, 'intro.requested', 'intro_request', row.id, trace.traceId);
  return requestView(row);
}

async function editVersion(
  tx: UserTx,
  userId: string,
  versionId: string,
  text: string,
): Promise<IntroVersionView> {
  // The same S3 gate as the request box: an edit walks around nothing (W3). One fixed sentence,
  // no audit row, and nothing that says what was cut.
  if (!editTextIsClean(text)) throw new AppError('invalid_request', WORDS_REFUSED);
  let saved: IntroVersionRow | null;
  try {
    saved = await saveIntroEdit(db(tx), userId, versionId, text);
  } catch (err) {
    if (err instanceof IntroSaveError && err.reason === 'full')
      throw new AppError(
        'conflict',
        `A profile keeps ${String(INTRO_VERSIONS_PER_PROFILE)} versions. Delete one first.`,
      );
    if (err instanceof IntroSaveError)
      throw new AppError('invalid_request', 'That cannot be saved');
    throw err;
  }
  if (saved === null) throw new AppError('not_found', 'Not found');
  await auditIntroAction(
    db(tx),
    userId,
    'intro.edited',
    'intro_version',
    saved.id,
    currentOrigin().traceId,
  );
  return { ...versionView(saved), seconds: Math.max(1, spokenSeconds(saved.spokenText)) };
}

export function createIntroAnswersService(): IntroAnswersService {
  return {
    owns: (tx, userId, versionId) => introVersionOwned(db(tx), userId, versionId),

    async list(tx, userId) {
      const versions = await listIntroVersions(db(tx), userId);
      const requests = await listIntroRequests(db(tx), userId);
      return { versions: versions.map(versionView), requests: requests.map(requestView) };
    },

    request: requestDraft,
    edit: editVersion,

    async delete(tx, userId, versionId) {
      if (!(await deleteIntroVersion(db(tx), userId, versionId)))
        throw new AppError('not_found', 'Not found');
      await auditIntroAction(
        db(tx),
        userId,
        'intro.deleted',
        'intro_version',
        versionId,
        currentOrigin().traceId,
      );
    },

    async dismiss(tx, userId, requestId) {
      if (!(await dismissIntroRequest(db(tx), userId, requestId)))
        throw new AppError('not_found', 'Not found');
      await auditIntroAction(
        db(tx),
        userId,
        'intro.dismissed',
        'intro_request',
        requestId,
        currentOrigin().traceId,
      );
    },
  };
}
