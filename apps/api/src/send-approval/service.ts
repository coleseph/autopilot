import { randomUUID } from 'node:crypto';
import {
  AppError,
  SEND_APPROVAL_VERSION,
  currentSendApprovalText,
  sendApprovalState,
  type FieldIssue,
  type SendApprovalRecord,
  type SendApprovalView,
  type SendScope,
} from '@autopilot/contracts';
import { compareScope, type ScopeField } from '@autopilot/core';
import {
  countSendingUnder,
  enqueueOutbox,
  existingCompanyIds,
  lockSendApproval,
  ownedProfileIds,
  readSendApproval,
  revokeSendPermits,
  writeGrant,
  writeNarrow,
  writeWithdraw,
  type SendApprovalStored,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { SendApprovalService, SendAuditClient } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const CLIENT_REASON = {
  web: 'client_web',
  ios: 'client_ios',
  android: 'client_android',
  extension: 'client_extension',
} as const satisfies Record<SendAuditClient, string>;

type Action =
  'send_approval.grant' | 'send_approval.widen' | 'send_approval.narrow' | 'send_approval.withdraw';

function recordOf(s: SendApprovalStored): SendApprovalRecord {
  return {
    status: s.status,
    textVersion: s.textVersion,
    scope: s.scope,
    grantedAt: s.grantedAt.toISOString(),
    changedAt: s.changedAt.toISOString(),
    withdrawnAt: s.withdrawnAt === null ? null : s.withdrawnAt.toISOString(),
  };
}

function viewOf(s: SendApprovalStored | null): SendApprovalView {
  return {
    version: SEND_APPROVAL_VERSION,
    text: currentSendApprovalText(),
    approval: s === null ? null : recordOf(s),
    ask: sendApprovalState(s).ask,
  };
}

const dedupe = (ids: readonly string[]): string[] => [...new Set(ids)].sort();

/** A scope with each set de-duplicated, so a repeated id never changes what is compared or stored. */
function normalised(scope: SendScope): SendScope {
  return {
    ...scope,
    profileIds: dedupe(scope.profileIds),
    excludedCompanyIds: dedupe(scope.excludedCompanyIds),
    answerGroups: [...new Set(scope.answerGroups)].sort(),
  };
}

const bad = (path: string, code: string): never => {
  throw new AppError('invalid_request', 'The scope has an id that is not valid', [{ path, code }]);
};

/** Profiles must be the caller's own, and excluded companies must exist (conditions 5 and 10). Unknown ids are 400, never dropped. */
async function checkIds(
  tx: Tx,
  userId: string,
  ids: { profiles: readonly string[]; companies: readonly string[] },
): Promise<void> {
  const owned = await ownedProfileIds(tx, userId, ids.profiles);
  if (ids.profiles.some((id) => !owned.has(id))) bad('body.scope.profileIds', 'unknown_profile');
  const known = await existingCompanyIds(tx, ids.companies);
  if (ids.companies.some((id) => !known.has(id)))
    bad('body.scope.excludedCompanyIds', 'unknown_company');
}

const isCurrent = (s: SendApprovalStored | null): s is SendApprovalStored =>
  s !== null && s.status === 'active' && s.textVersion >= SEND_APPROVAL_VERSION;

const audit = (tx: UserTx, userId: string, action: Action, client: SendAuditClient, detail = '') =>
  writeAudit(db(tx), {
    userId,
    actor: `user:${userId}`,
    action,
    target: { type: 'send_approval', id: `v${String(SEND_APPROVAL_VERSION)}${detail}` },
    reason: CLIENT_REASON[client],
  });

const counts = (scope: SendScope): string =>
  `:profiles=${String(scope.profileIds.length)},groups=${String(scope.answerGroups.length)},excluded=${String(scope.excludedCompanyIds.length)}`;
const fields = (list: readonly ScopeField[]): string => `:${[...list].sort().join(',')}`;
const notFound = (): AppError => new AppError('not_found', 'Not found');

const grant: SendApprovalService['grant'] = async (tx, userId, input) => {
  // Nobody can grant text they were not shown: the client echoes the version it rendered (condition 9).
  if (input.version !== SEND_APPROVAL_VERSION) {
    throw new AppError('conflict', 'The text changed; reload and read it again', [
      { path: 'version', code: 'stale_text' },
    ]);
  }
  const scope = normalised(input.scope);
  await checkIds(db(tx), userId, {
    profiles: scope.profileIds,
    companies: scope.excludedCompanyIds,
  });
  const existing = await lockSendApproval(db(tx), userId);
  let action: Action = 'send_approval.grant';
  if (isCurrent(existing)) {
    if (compareScope(existing.scope, scope).widened.length === 0) {
      throw new AppError('conflict', 'This does not widen the approval; narrow it instead', [
        { path: 'body.scope', code: 'not_widening' },
      ]);
    }
    action = 'send_approval.widen';
  }
  await writeGrant(db(tx), userId, {
    approvalId: randomUUID(),
    textVersion: SEND_APPROVAL_VERSION,
    scope,
    client: input.client,
    at: new Date(),
  });
  await audit(tx, userId, action, input.client, counts(scope));
  return viewOf(await readSendApproval(db(tx), userId));
};

const narrow: SendApprovalService['narrow'] = async (tx, userId, next, client) => {
  const existing = await lockSendApproval(db(tx), userId);
  if (!isCurrent(existing)) throw notFound();
  const scope = normalised(next);
  const { widened, narrowed } = compareScope(existing.scope, scope);
  if (widened.length > 0) {
    // The server decides what widens, field by field, even beside a narrowing field (condition 4).
    const issues: FieldIssue[] = widened.map((f) => ({
      path: `body.scope.${f}`,
      code: 'needs_step_up_route',
    }));
    throw new AppError('conflict', 'Widening the approval needs a fresh sign-in check', issues);
  }
  if (narrowed.length === 0) return viewOf(existing);
  await checkIds(db(tx), userId, { profiles: [], companies: scope.excludedCompanyIds });
  if (!(await writeNarrow(db(tx), userId, scope, new Date()))) throw notFound();
  await audit(tx, userId, 'send_approval.narrow', client, fields(narrowed));
  return viewOf(await readSendApproval(db(tx), userId));
};

const withdraw: SendApprovalService['withdraw'] = async (tx, userId, client) => {
  const existing = await lockSendApproval(db(tx), userId);
  if (existing === null || existing.status !== 'active') throw notFound();
  const at = new Date();
  if (!(await writeWithdraw(db(tx), userId, at))) throw notFound();
  // T-957 D3: a browser's unused permit dies with the approval, under the same row lock.
  await revokeSendPermits(db(tx), userId);
  await audit(tx, userId, 'send_approval.withdraw', client);
  // D9: the worker moves queued sends to review. Same transaction, so a withdrawal always has its step.
  await enqueueOutbox(db(tx), {
    userId,
    topic: 'send_approval.withdrawn',
    payload: { userId },
    trace: currentOrigin(),
    idempotencyKey: `send_approval.withdrawn:${existing.approvalId}:${at.toISOString()}`,
  });
  // D10: a send already past its click finishes and counts as sent. The count is read under the same row
  // lock the click gate takes, so every send is either counted here or refused at its click.
  const alreadySending = await countSendingUnder(db(tx), userId, existing.approvalId);
  return { withdrawnAt: at.toISOString(), alreadySending };
};

const view: SendApprovalService['view'] = async (tx, userId) =>
  viewOf(await readSendApproval(db(tx), userId));

const status: SendApprovalService['status'] = async (tx, userId) => {
  const stored = await readSendApproval(db(tx), userId);
  const state = sendApprovalState(stored);
  const outdated = stored !== null && stored.textVersion < SEND_APPROVAL_VERSION;
  return {
    ask: state.ask,
    status: stored === null ? 'none' : outdated ? 'outdated' : stored.status,
  };
};

/**
 * Send approval routes' service (T-955 section 5). Every change and its audit row commit in the caller's
 * one transaction, under the row lock that the send check shares (condition 1). The audit row carries the
 * text version and field names or counts in its target, the client in its reason, and the trace id; never
 * the text, a company or an answer (condition 6).
 */
export function createSendApprovalService(): SendApprovalService {
  return { view, status, grant, narrow, withdraw };
}
