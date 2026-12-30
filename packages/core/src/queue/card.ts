/**
 * T-852: the two sentences on a job card, built from the fit components stored with the match
 * (T-309). Deterministic: every word comes from a measure that was computed. Stored JSON from an
 * older scorer or a bad row yields nulls, never a guess.
 */
import { KNOCKOUT_LABEL, COMPONENT_LABEL } from '../scoring/fit.js';
import { COMPONENT_KEYS, type ComponentKey, type KnockoutHit } from '../scoring/types.js';

export interface FitSummary {
  readonly reason: string | null;
  readonly gap: string | null;
}

interface Measure {
  readonly key: ComponentKey;
  readonly value: number;
  readonly note: string;
}

/** Freshness is shown on the card as the posting's age, so it is neither a reason nor a gap. */
const SKIPPED: ReadonlySet<ComponentKey> = new Set(['recency', 'rerank']);

const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;

function measures(stored: Record<string, unknown>): Measure[] {
  return COMPONENT_KEYS.flatMap((key) => {
    const c = record(stored[key]);
    return !SKIPPED.has(key) && typeof c?.['value'] === 'number' && typeof c['note'] === 'string'
      ? [{ key, value: c['value'], note: c['note'] }]
      : [];
  });
}

const named = (m: Measure): string => `${COMPONENT_LABEL[m.key]} (${m.note})`;

function reasonFrom(found: readonly Measure[]): string | null {
  const best = [...found].sort((a, b) => b.value - a.value);
  const strong = best.filter((m) => m.value >= 0.8).slice(0, 2);
  if (strong.length > 0) return `Strong on ${strong.map(named).join(' and ')}.`;
  const first = best[0];
  return first === undefined || first.value < 0.5 ? null : `Best match is ${named(first)}.`;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function unanswered(stored: Record<string, unknown>): string | null {
  const list = stored['unknowns'];
  const first = Array.isArray(list) ? record(list[0]) : null;
  const kind = first?.['kind'];
  if (typeof kind !== 'string' || !Object.hasOwn(KNOCKOUT_LABEL, kind)) return null;
  const label = KNOCKOUT_LABEL[kind as KnockoutHit['kind']];
  const detail = first?.['detail'];
  return `Check: requires ${typeof detail === 'string' && detail !== '' ? `${label} (${detail})` : label}.`;
}

function gapFrom(found: readonly Measure[], stored: Record<string, unknown>): string | null {
  const weakest = [...found].sort((a, b) => a.value - b.value)[0];
  return weakest !== undefined && weakest.value < 0.5
    ? `${capital(COMPONENT_LABEL[weakest.key])}: ${weakest.note}.`
    : unanswered(stored);
}

export function fitSummary(stored: unknown): FitSummary {
  const parts = record(stored);
  if (parts === null) return { reason: null, gap: null };
  const found = measures(parts);
  return { reason: reasonFrom(found), gap: gapFrom(found, parts) };
}
