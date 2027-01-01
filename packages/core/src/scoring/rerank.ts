/**
 * Deterministic halves of the rerank pass (T-309 part 3, docs/design/T-309.md step 5). The model
 * call lives in the worker; this file picks which jobs go to it and turns its answer back into
 * `rerank` components, trusting nothing about the answer beyond its schema.
 */
import type { Component, FitResult } from './types.js';

/** Rerank covers only the top 20 by pre-rerank score (doc 04 section 10). */
export const RERANK_LIMIT = 20;
/** Stored reasons are short single lines; longer model text is cut, never passed through. */
export const RERANK_REASON_MAX = 200;

export interface RerankCandidate {
  readonly jobId: string;
  readonly result: FitResult;
}

/**
 * The jobs to rerank: `scored` only (knocked-out and filtered jobs stay where they are, so a model
 * can never lift them), highest score first, ties by job id so the choice is stable.
 */
export function selectForRerank(
  candidates: readonly RerankCandidate[],
  limit: number = RERANK_LIMIT,
): string[] {
  const scored: { jobId: string; score: number }[] = [];
  for (const c of candidates) {
    if (c.result.status === 'scored') scored.push({ jobId: c.jobId, score: c.result.score });
  }
  scored.sort((a, b) => b.score - a.score || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));
  return scored.slice(0, limit).map((s) => s.jobId);
}

/** The short label each job carries in the prompt: `j1`..`jN`, in `jobIds` order. */
export function rerankRef(index: number): string {
  return `j${String(index + 1)}`;
}

/** Collapses whitespace and control characters, then cuts to `RERANK_REASON_MAX`. */
export function cleanReason(text: string): string {
  let out = '';
  let space = false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const blank = code < 0x20 || code === 0x7f || ch.trim() === '';
    if (blank) {
      space = out.length > 0;
      continue;
    }
    if (space) out += ' ';
    space = false;
    out += ch;
  }
  return out.length > RERANK_REASON_MAX ? out.slice(0, RERANK_REASON_MAX) : out;
}

/**
 * Maps the model's results back to job ids. Unknown refs and repeats after the first are dropped;
 * a job the model skipped gets no entry and keeps "not reranked".
 */
export function applyRerank(
  jobIds: readonly string[],
  results: readonly { readonly ref: string; readonly fit: number; readonly reason: string }[],
): Map<string, Component> {
  const byRef = new Map(jobIds.map((id, i) => [rerankRef(i), id] as const));
  const out = new Map<string, Component>();
  for (const r of results) {
    const jobId = byRef.get(r.ref);
    if (jobId === undefined || out.has(jobId)) continue;
    if (!Number.isFinite(r.fit) || r.fit < 0 || r.fit > 1) continue;
    const note = cleanReason(r.reason);
    out.set(jobId, { value: r.fit, note: note === '' ? 'model review' : note });
  }
  return out;
}

/* ---- T-979: one answer per job, asked again only when what the model reads changes ---- */

/** Hours after a try that brought no answer before the next try (docs/design/T-979.md D5). */
export const RERANK_RETRY_AFTER_HOURS = 24;
/** Tries for one key that may bring no answer; after that the job waits for a new key. */
export const RERANK_MAX_TRIES = 3;
/** Jobs per call on the second try; the third try is alone. */
export const RERANK_RETRY_GROUP = 5;

export interface RerankKeyParts {
  /** The route's prompt version, model and effort: a change of any scores again. */
  readonly route: string;
  readonly seekerText: string;
  /** The job's prompt line without its ref, exactly as sent. */
  readonly jobLine: string;
}

/**
 * What an answer was about: sha256 over the route, the seeker text and the job line, in that order,
 * each with its length in front.
 * The hash is passed in because core imports nothing but contracts. The key is a digest over S1
 * values, so it is never logged or counted, only stored beside the match.
 */
export function rerankKey(parts: RerankKeyParts, sha256Hex: (text: string) => string): string {
  // Each field is length-prefixed: the seeker text has line breaks, so a bare separator could not
  // tell where one field ends (docs/design/T-979.md D2 says "\n"; this is the same hash made safe).
  const field = (f: string): string => `${String(f.length)}:${f}`;
  return sha256Hex([parts.route, parts.seekerText, parts.jobLine].map(field).join('\n'));
}

/** What the match row remembers about the last answer or try (null when it never had one). */
export interface StoredRerank {
  readonly key: string | null;
  readonly hasAnswer: boolean;
  readonly tries: number;
  /** The last try, on the database clock, in epoch milliseconds. */
  readonly triedAtMs: number | null;
}

export type RerankDue =
  | { readonly due: false; readonly why: 'reused' | 'waiting' | 'given_up' }
  | { readonly due: true; readonly tries: number };

/**
 * Whether a job goes to the model now (D4, D5). A new key is a first try. The same key with an
 * answer is reused. The same key with no answer is tried again 24 hours after the last try, up to
 * three tries; the first try of a key that has no answer yet (tries 0) is at once.
 */
export function rerankDue(
  currentKey: string,
  stored: StoredRerank | null,
  nowMs: number,
): RerankDue {
  if (stored === null || stored.key !== currentKey) return { due: true, tries: 0 };
  if (stored.hasAnswer) return { due: false, why: 'reused' };
  if (stored.tries >= RERANK_MAX_TRIES) return { due: false, why: 'given_up' };
  if (stored.tries === 0) return { due: true, tries: 0 };
  const waitMs = RERANK_RETRY_AFTER_HOURS * 3_600_000;
  if (stored.triedAtMs === null || nowMs - stored.triedAtMs >= waitMs)
    return { due: true, tries: stored.tries };
  return { due: false, why: 'waiting' };
}

/**
 * The calls for the due jobs: first tries together, second tries in groups of five, third tries
 * alone. Jobs on different tries never share a call, so a posting that makes the model refuse
 * cannot keep its neighbours from an answer. Order inside a group follows `due`.
 */
export function planRerankCalls(
  due: readonly { readonly jobId: string; readonly tries: number }[],
): string[][] {
  const first = due.filter((d) => d.tries === 0).map((d) => d.jobId);
  const second = due.filter((d) => d.tries === 1).map((d) => d.jobId);
  const third = due.filter((d) => d.tries >= 2).map((d) => d.jobId);
  const calls: string[][] = [];
  for (let i = 0; i < first.length; i += RERANK_LIMIT) calls.push(first.slice(i, i + RERANK_LIMIT));
  for (let i = 0; i < second.length; i += RERANK_RETRY_GROUP)
    calls.push(second.slice(i, i + RERANK_RETRY_GROUP));
  for (const id of third) calls.push([id]);
  return calls;
}
