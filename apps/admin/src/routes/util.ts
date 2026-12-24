/** Small helpers the console routes share. Split out of app.ts (T-818). */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminSession } from '../session.js';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function cookieOf(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** The session without any pending WebAuthn challenge or enrolment hash (they are single use). */
export function withoutCeremony(s: AdminSession): AdminSession {
  const copy = { ...s };
  delete copy.challenge;
  delete copy.challengeFor;
  delete copy.enrolHash;
  return copy;
}

/** A WebAuthn ceremony response as posted by the browser script. */
export const WithResponse = z.object({ response: z.record(z.string(), z.unknown()) });
