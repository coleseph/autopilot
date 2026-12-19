/**
 * Ends a consumer's identity-provider (WorkOS) sessions when support revokes them (V7.4.5). Talks to the
 * WorkOS HTTP API directly, like sso.ts. The database side (audit row, extension tokens) has already
 * happened by the time this runs, so a failure here is safe to retry.
 *
 * Not yet exercised against a real WorkOS tenant; see docs/runbooks/admin-staging.md.
 */
export interface ProviderSessions {
  /** Revokes every active session of one provider user; returns how many were revoked. */
  revokeAll(providerUserId: string): Promise<number>;
}

export interface WorkOsSessionsConfig {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
}

const MAX_SESSIONS = 200;

export function createWorkOsSessions(config: WorkOsSessionsConfig): ProviderSessions {
  const base = config.baseUrl ?? 'https://api.workos.com';
  const doFetch = config.fetch ?? fetch;
  const headers = { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' };
  return {
    async revokeAll(providerUserId) {
      const url = new URL(
        `/user_management/users/${encodeURIComponent(providerUserId)}/sessions`,
        base,
      );
      url.searchParams.set('limit', String(MAX_SESSIONS));
      const res = await doFetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`identity provider answered ${String(res.status)}`);
      const body = (await res.json()) as { data?: { id?: string; status?: string }[] };
      const active = (body.data ?? []).filter(
        (s): s is { id: string; status?: string } =>
          typeof s.id === 'string' && (s.status === undefined || s.status === 'active'),
      );
      let revoked = 0;
      for (const s of active) {
        const r = await doFetch(new URL('/user_management/sessions/revoke', base), {
          method: 'POST',
          headers,
          body: JSON.stringify({ session_id: s.id }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) throw new Error(`identity provider answered ${String(r.status)}`);
        revoked += 1;
      }
      return revoked;
    },
  };
}
