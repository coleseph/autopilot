/**
 * Scripted AuthProvider for tests and local development (T-103 section 10).
 * No test calls WorkOS: this implements the same interface with in-memory state.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AuthMethod } from '@autopilot/contracts';
import type {
  AuthProvider,
  LoadedSession,
  ProviderSession,
  ProviderUser,
  SignInResult,
} from './types.js';

export interface FakeSignIn {
  readonly user: ProviderUser;
  readonly authMethod: AuthMethod;
  readonly linkedIdentity?: SignInResult['linkedIdentity'];
}

export class FakeProvider implements AuthProvider {
  /** code -> scripted sign-in. */
  readonly codes = new Map<string, FakeSignIn>();
  readonly sessions = new Map<string, ProviderSession>();
  /** sealed cookie value -> session id. */
  private readonly sealed = new Map<string, string>();
  readonly factors = new Map<string, { id: string }[]>();
  /** challenge id -> valid code. */
  readonly challenges = new Map<string, string>();
  readonly revoked: string[] = [];
  lastAuthorization: { state: string; maxAgeZero: boolean } | undefined;
  /** Total challenge verification calls, for attempt-limit tests. */
  verifyCalls = 0;
  validTotpCode = '123456';
  down = false;

  constructor(private readonly now: () => number = Date.now) {}

  script(code: string, signIn: FakeSignIn): void {
    this.codes.set(code, signIn);
  }

  authorizationUrl(input: { state: string; redirectUri: string; maxAgeZero: boolean }): string {
    this.lastAuthorization = { state: input.state, maxAgeZero: input.maxAgeZero };
    const u = new URL('https://auth.example.test/authorize');
    u.searchParams.set('state', input.state);
    u.searchParams.set('redirect_uri', input.redirectUri);
    if (input.maxAgeZero) u.searchParams.set('max_age', '0');
    return u.href;
  }

  authenticateWithCode(
    code: string,
    client: { ip: string; userAgent: string },
  ): Promise<SignInResult> {
    if (this.down) return Promise.reject(new Error('provider unavailable'));
    const scripted = this.codes.get(code);
    if (!scripted) return Promise.reject(new Error('invalid code'));
    this.codes.delete(code);
    const nowS = Math.floor(this.now() / 1000);
    const session: ProviderSession = {
      sid: `sess_${randomUUID()}`,
      providerUserId: scripted.user.id,
      authTime: nowS,
      authMethod: scripted.authMethod,
      createdAt: nowS,
      lastActiveAt: nowS,
      ip: client.ip,
      userAgent: client.userAgent,
    };
    this.sessions.set(session.sid, session);
    const sealedSession = `sealed_${randomBytes(12).toString('hex')}`;
    this.sealed.set(sealedSession, session.sid);
    return Promise.resolve({
      user: scripted.user,
      session,
      sealedSession,
      ...(scripted.linkedIdentity ? { linkedIdentity: scripted.linkedIdentity } : {}),
    });
  }

  /**
   * Test hook: a provider refresh. A new access token is minted (`createdAt` = its iat) but
   * `authTime` stays: WorkOS "advances [auth_time] only from an active authentication, not from a
   * refresh" (docs/authkit/reauthentication).
   */
  refreshSession(sid: string): void {
    const s = this.sessions.get(sid);
    const nowS = Math.floor(this.now() / 1000);
    if (s) this.sessions.set(sid, { ...s, createdAt: nowS, lastActiveAt: nowS });
  }

  /** Test hook: age a session as if it was created or last authenticated earlier. */
  patchSession(sid: string, patch: Partial<ProviderSession>): void {
    const s = this.sessions.get(sid);
    if (s) this.sessions.set(sid, { ...s, ...patch });
  }

  protected readonly users = new Map<string, ProviderUser>();
  registerUser(user: ProviderUser): void {
    this.users.set(user.id, user);
  }

  loadSession(sealed: string): Promise<LoadedSession | null> {
    if (this.down) return Promise.reject(new Error('provider unavailable'));
    const sid = this.sealed.get(sealed);
    const session = sid ? this.sessions.get(sid) : undefined;
    if (!session || this.revoked.includes(session.sid)) return Promise.resolve(null);
    const user =
      this.users.get(session.providerUserId) ?? this.userFromScripts(session.providerUserId);
    return Promise.resolve(user ? { user, session } : null);
  }

  private userFromScripts(id: string): ProviderUser | undefined {
    for (const s of this.codes.values()) if (s.user.id === id) return s.user;
    return undefined;
  }

  listSessions(providerUserId: string): Promise<ProviderSession[]> {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (s) => s.providerUserId === providerUserId && !this.revoked.includes(s.sid),
      ),
    );
  }

  revokeSession(sid: string): Promise<void> {
    this.revoked.push(sid);
    return Promise.resolve();
  }

  listTotpFactors(providerUserId: string): Promise<{ id: string }[]> {
    return Promise.resolve(this.factors.get(providerUserId) ?? []);
  }

  challenge(factorId: string): Promise<{ challengeId: string }> {
    const challengeId = `chal_${factorId}_${randomBytes(6).toString('hex')}`;
    this.challenges.set(challengeId, this.validTotpCode);
    return Promise.resolve({ challengeId });
  }

  verifyChallenge(challengeId: string, code: string): Promise<boolean> {
    this.verifyCalls++;
    return Promise.resolve(this.challenges.get(challengeId) === code);
  }
}

/**
 * Local development only (`pnpm dev:stack`, T-701 AC 5): the fake provider without a hosted sign-in
 * page. Every authorization sends the browser straight back to the callback with a fresh one-time
 * code for one fixed user, so the real callback, session and cookie code runs with no WorkOS
 * account. The composition root builds it only in dev and test with AUTH_DEV_EMAIL set.
 */
export class DevSignInProvider extends FakeProvider {
  private readonly devUser: ProviderUser;

  /**
   * `userFile` (AUTH_DEV_USER_FILE, local only): when set, each authorization reads the email to
   * sign in as from that file, so the system test can sign in as more than one user (T-810). A
   * missing, empty or invalid file falls back to `email`.
   */
  constructor(
    email: string,
    now?: () => number,
    private readonly userFile?: string,
  ) {
    super(now);
    this.devUser = this.devUserFor(email);
  }

  private devUserFor(email: string): ProviderUser {
    const id = `user_dev_${createHash('sha256').update(email).digest('hex').slice(0, 16)}`;
    const existing = this.users.get(id);
    if (existing !== undefined) return existing;
    const user: ProviderUser = { id, email, emailVerified: true };
    this.registerUser(user);
    // One TOTP factor that accepts the fake provider's fixed code, so step-up routes (extension
    // pairing, self-ID reads) can run locally and in the system test. Dev and test only, like the
    // password-less sign-in above, so it opens nothing the dev sign-in did not already.
    this.factors.set(id, [{ id: 'totp_dev' }]);
    return user;
  }

  private currentUser(): ProviderUser {
    if (this.userFile === undefined) return this.devUser;
    let raw: string;
    try {
      raw = readFileSync(this.userFile, 'utf8').trim();
    } catch {
      return this.devUser;
    }
    return DEV_EMAIL_RE.test(raw) ? this.devUserFor(raw.toLowerCase()) : this.devUser;
  }

  override authorizationUrl(input: {
    state: string;
    redirectUri: string;
    maxAgeZero: boolean;
  }): string {
    super.authorizationUrl(input);
    const code = `dev_${randomBytes(16).toString('hex')}`;
    this.script(code, { user: this.currentUser(), authMethod: 'other' });
    const u = new URL(input.redirectUri);
    u.searchParams.set('code', code);
    u.searchParams.set('state', input.state);
    return u.href;
  }
}

/** A plain address with no spaces; anything else in the user file is ignored. */
const DEV_EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;
