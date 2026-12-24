/** One-time enrolment codes for new staff keys (T-512). Split out of app.ts (T-818). */
import { createHash, randomBytes } from 'node:crypto';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** One-time enrolment codes look like ABCD-EFGH-IJKL-MNOP (80 bits, no look-alike characters). */
export function newEnrolmentCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(16);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return (chars.match(/.{4}/g) ?? []).join('-');
}
export const hashEnrolmentCode = (code: string) =>
  sha256(code.trim().toUpperCase().replaceAll(/[\s-]/g, ''));
/** The code is hashed without dashes, so the same value works however it is typed. */
export const enrolmentCodeHash = hashEnrolmentCode;
