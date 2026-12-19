/**
 * Staff sign-in through the company identity provider, via WorkOS (a separate organization from
 * consumer sign-in). This talks to the WorkOS HTTP API directly so the consumer SDK boundary stays
 * where it is. The hardware-key check is ours (webauthn.ts): WorkOS does not prove which factor the
 * identity provider used.
 *
 * Not yet exercised against a real WorkOS tenant; see docs/runbooks/admin-staging.md.
 */
export interface SsoIdentity {
  readonly authSubject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly organizationId: string | null;
  readonly authMethod: string | null;
}

export interface StaffSso {
  authorizationUrl(state: string): string;
  exchange(code: string): Promise<SsoIdentity>;
}

export interface SsoPolicy {
  readonly staffOrganizationId: string;
  readonly emailDomain: string;
}

export type SsoRefusal = 'wrong_organization' | 'not_sso' | 'email_unverified' | 'wrong_domain';

/** Only a verified company address from the staff organization, signed in with SSO, may continue. */
export function checkSsoIdentity(id: SsoIdentity, policy: SsoPolicy): SsoRefusal | null {
  if (id.organizationId !== policy.staffOrganizationId) return 'wrong_organization';
  if (id.authMethod !== 'SSO') return 'not_sso';
  if (!id.emailVerified) return 'email_unverified';
  const domain = id.email.toLowerCase().split('@')[1];
  if (domain !== policy.emailDomain.toLowerCase()) return 'wrong_domain';
  return null;
}

export interface WorkOsHttpConfig {
  readonly clientId: string;
  readonly apiKey: string;
  readonly organizationId: string;
  readonly redirectUri: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
}

export function createWorkOsSso(config: WorkOsHttpConfig): StaffSso {
  const base = config.baseUrl ?? 'https://api.workos.com';
  const doFetch = config.fetch ?? fetch;
  return {
    authorizationUrl(state) {
      const u = new URL('/user_management/authorize', base);
      u.searchParams.set('client_id', config.clientId);
      u.searchParams.set('redirect_uri', config.redirectUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('provider', 'authkit');
      u.searchParams.set('organization_id', config.organizationId);
      u.searchParams.set('state', state);
      return u.href;
    },
    async exchange(code) {
      const res = await doFetch(new URL('/user_management/authenticate', base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: config.clientId,
          client_secret: config.apiKey,
          grant_type: 'authorization_code',
          code,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`identity provider answered ${String(res.status)}`);
      const body = (await res.json()) as {
        user?: { id?: string; email?: string; email_verified?: boolean };
        organization_id?: string | null;
        authentication_method?: string | null;
      };
      if (!body.user?.id || !body.user.email) throw new Error('identity provider sent no user');
      return {
        authSubject: body.user.id,
        email: body.user.email,
        emailVerified: body.user.email_verified === true,
        organizationId: body.organization_id ?? null,
        authMethod: body.authentication_method ?? null,
      };
    },
  };
}
