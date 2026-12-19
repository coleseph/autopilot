/** Stable question ids for prep packs (T-601 design §4.3). */
import { createHash } from 'node:crypto';

/** Fixed namespace for question ids (UUIDv5 of the question key, design §4.3). */
export const QUESTION_NAMESPACE = '6f1d3c52-8a0e-5b7e-9c41-2d9a7e0b4f13';

/** RFC 9562 UUIDv5: SHA-1 of namespace bytes and name, version and variant bits set. */
export function uuidv5(name: string, namespace: string = QUESTION_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (ns.length !== 16) throw new Error('uuidv5: invalid namespace');
  const h = createHash('sha1').update(ns).update(name, 'utf8').digest().subarray(0, 16);
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
