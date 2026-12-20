/**
 * Third-party deletion hooks for account deletion (T-701 part 1e, docs/design/T-210.md section 3.2).
 * They run in the privacy role, before the database delete, while the rows that name the user's
 * third-party identities still exist. Each one is idempotent and treats "already gone" as success;
 * a transient failure throws, so the deletion stops before the database step and is retried.
 *
 * - `workos.delete_user`: deletes the user at WorkOS, which also ends every session there.
 * - `google.revoke`: revokes the Gmail OAuth grant at Google with the stored refresh token. The
 *   token row itself goes with the database cascade.
 * - `site.unpublish`: removes every published portfolio site. With no publisher configured it fails
 *   closed if a published site exists, so a deleted account never leaves a public page behind.
 */
import { randomUUID } from 'node:crypto';
import { getGmailConnection, portfolioSites, users, type DataAccess, type Tx } from '@autopilot/db';
import {
  GoogleHttpError,
  refreshTokenRef,
  type CredentialOpener,
  type GoogleOAuth,
} from '@autopilot/inbox';
import { currentTraceId } from '@autopilot/observability';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { SitePublisher } from '../../site/publish.js';
import type { ExternalDeletionHook } from '../hooks.js';

type Data = Pick<DataAccess, 'withSystemTx'>;

function asDeletion<T>(data: Data, userId: string, reason: string, fn: (tx: Tx) => Promise<T>) {
  return data.withSystemTx(
    { scope: 'account_deletion', userId, reason, traceId: currentTraceId() ?? randomUUID() },
    fn,
  );
}

/** The one WorkOS call the privacy role makes. */
export interface WorkOsUsers {
  /** Deletes the user; a user WorkOS no longer has counts as deleted. */
  deleteUser(workosUserId: string): Promise<void>;
}

export interface WorkOsUsersConfig {
  readonly apiKey: string;
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  readonly baseUrl?: string;
}

export function createWorkOsUsers(config: WorkOsUsersConfig): WorkOsUsers {
  const base = config.baseUrl ?? 'https://api.workos.com';
  const doFetch = config.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  return {
    async deleteUser(workosUserId) {
      const url = new URL(`/user_management/users/${encodeURIComponent(workosUserId)}`, base);
      const res = await doFetch(url.href, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok || res.status === 404) return;
      // The status only: a WorkOS error body can echo the request.
      throw new Error(`identity provider answered ${String(res.status)}`);
    },
  };
}

export function workosDeletionHook(deps: {
  readonly data: Data;
  readonly workos: WorkOsUsers;
}): ExternalDeletionHook {
  return {
    name: 'workos.delete_user',
    async run(userId) {
      const rows = await asDeletion(deps.data, userId, 'delete the WorkOS user', (tx) =>
        tx.select({ id: users.workosUserId }).from(users).where(eq(users.id, userId)),
      );
      const workosUserId = rows[0]?.id;
      if (workosUserId === undefined) return;
      await deps.workos.deleteUser(workosUserId);
    },
  };
}

export function googleGrantDeletionHook(deps: {
  readonly data: Data;
  readonly opener: CredentialOpener;
  readonly oauth: Pick<GoogleOAuth, 'revoke'>;
  readonly log?: { warn(msg: string, fields: { statusCode: number }): void };
}): ExternalDeletionHook {
  return {
    name: 'google.revoke',
    async run(userId) {
      const c = await asDeletion(deps.data, userId, 'revoke the Gmail grant', (tx) =>
        getGmailConnection(tx, userId),
      );
      if (c?.encRefreshToken == null) return;
      const token = await deps.opener.decrypt(refreshTokenRef(userId, c.id), c.encRefreshToken);
      try {
        await deps.oauth.revoke(token);
      } catch (err) {
        // A permanent refusal cannot succeed on retry; the stored token is the only copy and goes
        // with the cascade, which ends our access either way. Transient failures retry.
        if (err instanceof GoogleHttpError && err.status < 500) {
          deps.log?.warn('google revoke refused; the token is deleted with the account', {
            statusCode: err.status,
          });
          return;
        }
        throw err;
      }
    },
  };
}

export class SiteUnpublishUnavailableError extends Error {
  constructor() {
    super('a published portfolio site exists but no site publisher is configured');
    this.name = 'SiteUnpublishUnavailableError';
  }
}

/** The site address is the label before the sites domain. */
export function siteSlug(hostname: string): string {
  return hostname.split('.')[0] ?? hostname;
}

export function siteUnpublishHook(deps: {
  readonly data: Data;
  readonly publisher: Pick<SitePublisher, 'remove'> | undefined;
}): ExternalDeletionHook {
  return {
    name: 'site.unpublish',
    async run(userId) {
      const published = await asDeletion(deps.data, userId, 'unpublish portfolio sites', (tx) =>
        tx
          .select({ hostname: portfolioSites.hostname })
          .from(portfolioSites)
          .where(
            and(
              eq(portfolioSites.userId, userId),
              isNotNull(portfolioSites.publishedAt),
              isNotNull(portfolioSites.hostname),
            ),
          ),
      );
      if (published.length === 0) return;
      if (deps.publisher === undefined) throw new SiteUnpublishUnavailableError();
      for (const site of published)
        if (site.hostname !== null) await deps.publisher.remove(siteSlug(site.hostname));
    },
  };
}
