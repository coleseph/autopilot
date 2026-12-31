/**
 * Admin sessions (docs/design/T-512.md section 5): 8 h absolute, 30 min idle. The session is a sealed
 * cookie, so it cannot be forged or read, but it cannot be revoked server side either. Two things
 * make that safe: every request looks the staff member up again (a disabled member is refused at once),
 * and the cookie is a `__Host-` cookie that is HttpOnly, Secure and SameSite=Strict.
 *
 * Stages: `sso` after the identity provider (no data access yet) and `full` after the hardware key.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { seal, unseal } from './seal.js';

export const SESSION_COOKIE = '__Host-admin_session';
export const ABSOLUTE_MS = 8 * 60 * 60_000;
export const IDLE_MS = 30 * 60_000;

const SessionSchema = z.object({
  stage: z.enum(['sso', 'full']),
  staffId: z.uuid(),
  /** The member's `session_epoch` when this session began; a later value means "signed out everywhere". */
  epoch: z.number().int(),
  authSubject: z.string(),
  /** The address the identity provider verified at sign-in, never the one typed on a staff row. */
  verifiedEmail: z.string().max(320).optional(),
  csrf: z.string(),
  createdAt: z.number(),
  lastSeen: z.number(),
  /** The WebAuthn challenge issued for the next ceremony step; consumed on use. */
  challenge: z.string().optional(),
  /** The break-glass request a step-up challenge was issued for; a challenge works for that one step of that one request (`approve:<id>` or `issue:<id>`). */
  challengeFor: z.string().max(80).optional(),
  /** The enrolment code hash held between registration options and verification. */
  enrolHash: z.string().optional(),
});
export type AdminSession = z.infer<typeof SessionSchema>;

export function newSession(
  stage: AdminSession['stage'],
  who: { staffId: string; authSubject: string; epoch: number; verifiedEmail?: string | undefined },
  now: number,
): AdminSession {
  return {
    stage,
    ...who,
    csrf: randomBytes(24).toString('base64url'),
    createdAt: now,
    lastSeen: now,
  };
}

export function sealSession(key: Buffer, s: AdminSession): string {
  return seal(key, s);
}

/** The session if it is valid and not expired, else null. */
export function readSession(
  key: Buffer,
  token: string | undefined,
  now: number,
): AdminSession | null {
  if (token === undefined || token.length > 4096) return null;
  const parsed = SessionSchema.safeParse(unseal(key, token));
  if (!parsed.success) return null;
  const s = parsed.data;
  if (now - s.createdAt > ABSOLUTE_MS || now - s.lastSeen > IDLE_MS || s.createdAt > now + 60_000) {
    return null;
  }
  return s;
}

export function cookieHeader(name: string, value: string, maxAgeS: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${String(maxAgeS)}`;
}
