/**
 * T-803 (audit 2 F-28): what a deletion request revokes besides the database rows. Every web
 * session of the user at the identity provider goes, except the one the request came from (the
 * person still needs the status and cancel screens), and the extension pairings the request
 * revoked are put in the deny set so their tokens stop at once.
 *
 * The provider user id comes from the user's own row, not from the caller. Each revoked session is
 * audited by session id only. Repeatable: a session that is already gone is not listed again, and
 * a provider error is thrown to the caller (the request answers 5xx and a retry revokes again), so
 * a failure never reads as success.
 */
import { users, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { denyPairings } from '../auth/extension-tokens.js';
import type { AuthServices } from '../auth/services.js';

export interface SessionRevokerDeps {
  readonly data: DataAccess;
  readonly auth: Pick<AuthServices, 'provider' | 'audit' | 'kv' | 'now'>;
}

export type SessionRevoker = (input: {
  readonly userId: string;
  readonly keepSessionId: string | null;
  readonly pairingIds: readonly string[];
}) => Promise<void>;

export function createSessionRevoker(deps: SessionRevokerDeps): SessionRevoker {
  const { data, auth } = deps;
  return async ({ userId, keepSessionId, pairingIds }) => {
    const traceId = currentTraceId() ?? randomUUID();
    await denyPairings(auth, pairingIds);
    const [row] = await data.withUserTx(userId, (tx) =>
      tx.select({ idp: users.workosUserId }).from(users).where(eq(users.id, userId)).limit(1),
    );
    if (row === undefined) return;
    const sessions = await auth.provider.listSessions(row.idp);
    for (const s of sessions) {
      if (s.sid === keepSessionId) continue;
      await auth.provider.revokeSession(s.sid);
      await auth.audit.record({
        name: 'auth.session.revoke',
        userId,
        traceId,
        subjectId: s.sid,
        outcome: 'ok',
        detail: 'account_deletion_request',
      });
    }
  };
}
