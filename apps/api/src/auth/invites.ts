/** Invitation codes on the way into sign-up (T-991). The code is hashed at once and not kept. */
import { createHmac } from 'node:crypto';

/** A code as typed: case, spaces and dashes do not matter. */
export const normalizeInviteCode = (code: string): string =>
  code.replace(/[\s-]/gu, '').toUpperCase();

export const inviteHash = (key: Uint8Array, code: string): Buffer =>
  createHmac('sha256', key).update(normalizeInviteCode(code)).digest();
