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
