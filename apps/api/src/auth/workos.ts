/**
 * WorkOS AuthKit adapter (ADR-0006). This is the ONLY file that imports
 * @workos-inc/node (Semgrep rule autopilot.workos-sdk-boundary and the
 * provider-boundary test). Every method maps SDK types to ours at the edge.
 *
 * Environment settings this relies on (checked by tools/auth/check-workos-config.ts in deploy):
 * passkeys, Magic Auth and Google OAuth on; password sign-in OFF; SMS MFA OFF; MFA required.
 */
import type { AuthMethod } from '@autopilot/contracts';
import { WorkOS } from '@workos-inc/node';
import type {
  AuthProvider,
  LoadedSession,
  ProviderSession,
  ProviderUser,
  SignInResult,
} from './types.js';

export interface WorkOsConfig {
  readonly apiKey: string;
  readonly clientId: string;
  /** 32+ character secret that seals the session cookie (Secrets Manager). */
  readonly cookiePassword: string;
}

/** Auth methods we allow and how they map. Anything else maps to 'other' and cannot satisfy step-up. */
export function mapAuthMethod(method: string | undefined): AuthMethod {
  switch (method) {
    case 'Passkey':
      return 'passkey';
    case 'MagicAuth':
      return 'magic_auth';
    case 'GoogleOAuth':
      return 'google';
    default:
      return 'other';
  }
}

/** A first name for display: trimmed, control characters dropped, capped; empty means none. */
export function displayNameOf(raw: string | null | undefined): string | undefined {
  const clean = Array.from(raw ?? '')
    .filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, 60);
  return clean === '' ? undefined : clean;
}

function toUser(u: {
  id: string;
  email: string;
  emailVerified: boolean;
  firstName?: string | null;
}): ProviderUser {
  const firstName = displayNameOf(u.firstName);
  return {
    id: u.id,
    email: u.email,
    emailVerified: u.emailVerified,
    ...(firstName === undefined ? {} : { firstName }),
  };
}

export class WorkOsProvider implements AuthProvider {
  private readonly workos: WorkOS;

  constructor(private readonly config: WorkOsConfig) {
    this.workos = new WorkOS(config.apiKey, { clientId: config.clientId });
  }

  authorizationUrl(input: { state: string; redirectUri: string; maxAgeZero: boolean }): string {
    return this.workos.userManagement.getAuthorizationUrl({
      clientId: this.config.clientId,
      provider: 'authkit',
      redirectUri: input.redirectUri,
      state: input.state,
      // RFC 9470: force an interactive sign-in. The second factor is checked by step-up.ts, not assumed.
      ...(input.maxAgeZero ? { maxAge: 0 } : {}),
    });
  }

  async authenticateWithCode(
    code: string,
    client: { ip: string; userAgent: string },
  ): Promise<SignInResult> {
    const res = await this.workos.userManagement.authenticateWithCode({
      clientId: this.config.clientId,
      code,
      ipAddress: client.ip,
      userAgent: client.userAgent,
      session: { sealSession: true, cookiePassword: this.config.cookiePassword },
    });
    const claims = await this.workos.userManagement.verifyAccessToken(res.accessToken);
    if (!claims || !res.sealedSession) throw new Error('provider returned no verifiable session');
    return {
      user: toUser(res.user),
      sealedSession: res.sealedSession,
      session: {
        sid: claims.sid,
        providerUserId: res.user.id,
        authTime: claims.auth_time,
        authMethod: mapAuthMethod(res.authenticationMethod),
        createdAt: claims.iat,
        lastActiveAt: claims.iat,
        ip: client.ip,
        userAgent: client.userAgent,
      },
    };
  }

  async loadSession(sealed: string): Promise<LoadedSession | null> {
    const cookieSession = this.workos.userManagement.loadSealedSession({
      sessionData: sealed,
      cookiePassword: this.config.cookiePassword,
    });
    const auth = await cookieSession.authenticate();
    let user: ProviderUser;
    let sid: string;
    let method: string | undefined;
    let accessToken: string;
    let refreshedSealed: string | undefined;
    if (auth.authenticated) {
      user = toUser(auth.user);
      sid = auth.sessionId;
      method = auth.authenticationMethod;
      accessToken = auth.accessToken;
    } else {
      const refreshed = await cookieSession.refresh({ cookiePassword: this.config.cookiePassword });
      if (!refreshed.authenticated || !refreshed.session?.accessToken) return null;
      user = toUser(refreshed.user);
      sid = refreshed.sessionId;
      method = refreshed.authenticationMethod;
      accessToken = refreshed.session.accessToken;
      refreshedSealed = refreshed.sealedSession;
    }
    const claims = await this.workos.userManagement.verifyAccessToken(accessToken);
    if (!claims) return null;
    const loaded: LoadedSession = {
      user,
      session: {
        sid,
        providerUserId: user.id,
        authTime: claims.auth_time,
        authMethod: mapAuthMethod(method),
        createdAt: claims.iat,
        lastActiveAt: claims.iat,
        ip: '',
        userAgent: '',
      },
    };
    return refreshedSealed ? { ...loaded, refreshedSealed } : loaded;
  }

  async listSessions(providerUserId: string): Promise<ProviderSession[]> {
    const page = await this.workos.userManagement.listSessions(providerUserId);
    return page.data
      .filter((x) => x.status === 'active')
      .map((x) => ({
        sid: x.id,
        providerUserId,
        authTime: Math.floor(x.createdAt.getTime() / 1000),
        authMethod:
          x.authMethod === 'passkey'
            ? 'passkey'
            : x.authMethod === 'magic_code'
              ? 'magic_auth'
              : x.authMethod === 'oauth'
                ? 'google'
                : 'other',
        createdAt: Math.floor(x.createdAt.getTime() / 1000),
        lastActiveAt: Math.floor(x.updatedAt.getTime() / 1000),
        ip: x.ipAddress ?? '',
        userAgent: x.userAgent ?? '',
      }));
  }

  async revokeSession(sid: string): Promise<void> {
    await this.workos.userManagement.revokeSession({ sessionId: sid });
  }

  async listTotpFactors(providerUserId: string): Promise<{ id: string }[]> {
    const page = await this.workos.multiFactorAuth.listUserAuthFactors({ userId: providerUserId });
    return page.data.filter((f) => f.type === 'totp').map((f) => ({ id: f.id }));
  }

  async challenge(factorId: string): Promise<{ challengeId: string }> {
    const c = await this.workos.multiFactorAuth.challengeFactor({
      authenticationFactorId: factorId,
    });
    return { challengeId: c.id };
  }

  async verifyChallenge(challengeId: string, code: string): Promise<boolean> {
    const r = await this.workos.multiFactorAuth.verifyChallenge({
      authenticationChallengeId: challengeId,
      code,
    });
    return r.valid;
  }
}
