/**
 * What still stands between a filled form and its submit button, by kind (T-405). In its own file
 * because the extension reads it (T-957) and must never import the runner's submit step.
 */
import { detectChallenges, stoppingChallenges } from '../dom/challenges.js';
import type { DomSnapshot } from '../dom/snapshot.js';
import type { PageSpec } from './execute.js';

export interface Issue {
  readonly kind: 'challenge' | 'invalid_field' | 'required_empty' | 'page_error';
  readonly signature?: string;
  readonly label?: string;
  /** Page text (an error message), trimmed; never a field value. */
  readonly detail?: string;
}

export function issuesOf(snap: DomSnapshot, spec: PageSpec, passiveChecksOpen = false): Issue[] {
  const stopping = stoppingChallenges(detectChallenges(snap), passiveChecksOpen);
  const issues: Issue[] = stopping.map((c) => ({
    kind: 'challenge' as const,
    detail: c.kind,
  }));
  const schema = spec.parseForm(snap);
  const bySelector = new Map(snap.controls.map((c) => [c.selector, c]));
  for (const f of schema.fields) {
    if (!f.locator?.visible) continue;
    const sels = [f.locator.selector, ...Object.values(f.locator.options ?? {})];
    const controls = sels.map((s) => bySelector.get(s)).filter((c) => c !== undefined);
    if (controls.some((c) => c.invalid))
      issues.push({ kind: 'invalid_field', signature: f.signature, label: f.label });
    else if (f.required && controls.length > 0 && controls.every((c) => c.empty))
      issues.push({ kind: 'required_empty', signature: f.signature, label: f.label });
  }
  for (const a of snap.alerts) issues.push({ kind: 'page_error', detail: a.slice(0, 200) });
  return issues;
}
