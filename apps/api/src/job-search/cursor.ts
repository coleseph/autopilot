/**
 * The search cursor (T-961 D7): the last row's sort key and id, the index cut `asOf`, how deep the
 * person has paged, and a keyed hash of the search it belongs to, all signed with HMAC-SHA256 under
 * a server subkey. A cursor never carries `q` (S1), is bound to the user for `for_me`, and a bad
 * one is a 400 that does not echo it.
 */
import { AppError, JOB_SEARCH_MAX_DEPTH, JOB_SEARCH_SORTS } from '@autopilot/contracts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const Payload = z.strictObject({
  v: z.literal(1),
  sort: z.enum(JOB_SEARCH_SORTS),
  key: z.string().max(64).nullable(),
  id: z.uuid(),
  asOf: z.number().int().min(0),
  depth: z.number().int().min(1).max(JOB_SEARCH_MAX_DEPTH),
  fh: z.string().regex(/^[0-9a-f]{32}$/),
  u: z.uuid().optional(),
});
export type CursorPayload = z.infer<typeof Payload>;

const bad = () => new AppError('invalid_request', 'The cursor is not valid for this search');

const sign = (key: Buffer, body: string): Buffer => createHmac('sha256', key).update(body).digest();

export function encodeCursor(payload: CursorPayload, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(Payload.parse(payload))).toString('base64url');
  return `${body}.${sign(key, body).toString('base64url')}`;
}

export function decodeCursor(raw: string, key: Buffer): CursorPayload {
  const [body, mac, extra] = raw.split('.');
  if (body === undefined || mac === undefined || extra !== undefined) throw bad();
  const given = Buffer.from(mac, 'base64url');
  const want = sign(key, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) throw bad();
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw bad();
  }
  const parsed = Payload.safeParse(json);
  if (!parsed.success) throw bad();
  return parsed.data;
}

/**
 * A keyed hash of the search a cursor belongs to, so one search's cursor cannot be replayed on
 * another. Keyed, because `q` is S1 and a plain hash of it would be a dictionary target.
 */
export function filterHash(canonical: unknown, key: Buffer): string {
  return createHmac('sha256', key).update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}
