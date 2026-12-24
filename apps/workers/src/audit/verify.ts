/**
 * Verifies the hash chain of an audit export (CO-20). Pure: the caller lists and downloads the
 * objects (the MFA verifier role can read this bucket) and passes their uncompressed text.
 *
 * A crash between the PUT and the cursor advance re-sends a batch. If a user was deleted in the
 * meantime the rows differ, so the key differs: two objects then share a seq and a prev_sha256.
 * The chain picks the one whose SHA-256 the next object names; the other is reported as an
 * orphan, not as a break.
 */
import { createHash } from 'node:crypto';

export interface ChainObject {
  readonly key: string;
  readonly text: string;
}

export interface ChainResult {
  /** True when every link from the first object to the last checks out. */
  readonly ok: boolean;
  /** Keys in chain order. */
  readonly chain: readonly string[];
  /** Objects whose seq was re-sent and that no later object names. Harmless. */
  readonly orphans: readonly string[];
  /** What is wrong: a missing seq, a prev_sha256 no object matches, an unreadable header. */
  readonly breaks: readonly string[];
}

interface Parsed {
  readonly key: string;
  readonly seq: number;
  readonly prev: string | null;
  readonly sha: string;
}

function parse(o: ChainObject): Parsed | null {
  const first = o.text.split('\n', 1)[0] ?? '';
  try {
    const h = JSON.parse(first) as { seq?: unknown; prev_sha256?: unknown };
    if (typeof h.seq !== 'number' || !Number.isInteger(h.seq)) return null;
    const prev = typeof h.prev_sha256 === 'string' && h.prev_sha256 !== '' ? h.prev_sha256 : null;
    return {
      key: o.key,
      seq: h.seq,
      prev,
      sha: createHash('sha256').update(o.text).digest('hex'),
    };
  } catch {
    return null;
  }
}

export function verifyAuditChain(objects: readonly ChainObject[]): ChainResult {
  const breaks: string[] = [];
  const bySeq = new Map<number, Parsed[]>();
  for (const o of objects) {
    const p = parse(o);
    if (p === null) {
      breaks.push(`${o.key}: header is not readable`);
      continue;
    }
    bySeq.set(p.seq, [...(bySeq.get(p.seq) ?? []), p]);
  }
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);
  const chain: Parsed[] = [];
  const orphans: string[] = [];
  let prevSha: string | null = null;
  let expected = seqs[0];
  for (const seq of seqs) {
    if (seq !== expected) breaks.push(`seq ${String(expected)} to ${String(seq - 1)} missing`);
    expected = seq + 1;
    const candidates = bySeq.get(seq) ?? [];
    // Candidates continue the chain when their prev matches; the first object has no prev.
    const linked: Parsed[] = candidates.filter((c) =>
      chain.length === 0 ? true : c.prev === prevSha,
    );
    if (linked.length === 0) {
      breaks.push(`seq ${String(seq)}: no object continues the chain`);
      orphans.push(...candidates.map((c) => c.key));
      continue;
    }
    // Pick the one the next seq names; at the tail (nothing names it yet) take them all as
    // candidates and keep the newest key as the chain.
    const next = bySeq.get(seq + 1) ?? [];
    const named = linked.filter((c) => next.some((n) => n.prev === c.sha));
    const pick = named[0] ?? linked[linked.length - 1];
    if (pick === undefined) continue;
    chain.push(pick);
    prevSha = pick.sha;
    for (const c of candidates) if (c !== pick) orphans.push(c.key);
  }
  return { ok: breaks.length === 0, chain: chain.map((c) => c.key), orphans, breaks };
}
