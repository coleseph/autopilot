/**
 * Validation of model enrichment output (T-306 section 5.3). Pure. Quotes must be located in the
 * posting; the deterministic detector adds recall and the model cannot remove its hits.
 */
import { locate } from '../text/locate.js';
import { DETECTOR_RULES, OPTIONAL_CUES, type KnockoutKind } from './knockouts.data.js';

export interface KnockoutInput {
  readonly kind: KnockoutKind;
  readonly quote: string;
  readonly detail: string | null;
  readonly required: boolean;
}

export interface Knockout extends KnockoutInput {
  readonly quoteStart: number;
  readonly quoteEnd: number;
  readonly source: 'model' | 'detector';
}

export interface RequirementInput {
  readonly text: string;
  readonly kind: string;
  readonly required: boolean;
  readonly years: number | null;
}

const CONTEXT = 80;
const MAX_QUOTE = 300;

/** Widens a match to its sentence or line so the stored quote reads as the posting does. */
function sentenceAround(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  while (s > 0 && start - s < MAX_QUOTE) {
    const prev = text[s - 1] ?? '';
    if (prev === '\n') break;
    if (/[.!?]/.test(prev) && /\s/.test(text[s] ?? '')) break;
    s -= 1;
  }
  while (s < start && /[\s\-*•]/.test(text[s] ?? '')) s += 1;
  let e = end;
  while (e < text.length && e - end < MAX_QUOTE) {
    const ch = text[e] ?? '';
    if (ch === '\n') break;
    if (/[.!?]/.test(ch) && (e + 1 >= text.length || /\s/.test(text[e + 1] ?? ''))) {
      e += 1;
      break;
    }
    e += 1;
  }
  return { start: s, end: e };
}

/** Hits of the deterministic detector, each with its located span. */
export function detectKnockouts(description: string): Knockout[] {
  const out: Knockout[] = [];
  const seen = new Set<string>();
  for (const rule of DETECTOR_RULES) {
    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const re = new RegExp(rule.pattern.source, flags);
    for (let m = re.exec(description); m !== null; m = re.exec(description)) {
      if (m[0] === '') {
        re.lastIndex += 1;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      const around = description.slice(Math.max(0, start - CONTEXT), end + CONTEXT);
      const optional = OPTIONAL_CUES.test(around) && rule.kind !== 'no_sponsorship';
      const span = sentenceAround(description, start, end);
      if (
        out.some((o) => o.kind === rule.kind && o.quoteStart < span.end && span.start < o.quoteEnd)
      )
        continue;
      const key = `${rule.kind}:${String(span.start)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: rule.kind,
        quote: description.slice(span.start, span.end).trim(),
        detail: rule.detail ?? null,
        required: !optional,
        quoteStart: span.start,
        quoteEnd: span.end,
        source: 'detector',
      });
      if (out.length >= 40) return out;
    }
  }
  return out;
}

const overlaps = (
  a: { quoteStart: number; quoteEnd: number },
  b: { quoteStart: number; quoteEnd: number },
) => a.quoteStart < b.quoteEnd && b.quoteStart < a.quoteEnd;

/**
 * Model knockouts whose quote is in the posting, plus detector hits the model missed. Unlocated
 * model items are dropped. A model item on the same span and kind as a detector hit is merged: the
 * detector's span stays and the model's detail is kept.
 */
export function validateKnockouts(
  description: string,
  model: readonly KnockoutInput[],
): { knockouts: Knockout[]; dropped: number } {
  const located: Knockout[] = [];
  let dropped = 0;
  for (const k of model) {
    const span = locate(description, k.quote);
    if (span === null) {
      dropped += 1;
      continue;
    }
    located.push({ ...k, quoteStart: span.start, quoteEnd: span.end, source: 'model' });
  }
  const merged: Knockout[] = [];
  for (const d of detectKnockouts(description)) {
    const twin = located.find((m) => m.kind === d.kind && overlaps(m, d));
    merged.push(twin !== undefined && twin.detail !== null ? { ...d, detail: twin.detail } : d);
  }
  for (const m of located) {
    if (merged.some((d) => d.kind === m.kind && overlaps(m, d))) continue;
    merged.push(m);
  }
  merged.sort((a, b) => a.quoteStart - b.quoteStart || a.kind.localeCompare(b.kind));
  return { knockouts: merged.slice(0, 40), dropped };
}

/** Drops requirements the posting does not contain; `years` must appear in the located sentence. */
export function validateRequirements(
  description: string,
  model: readonly RequirementInput[],
): { requirements: RequirementInput[]; dropped: number } {
  const out: RequirementInput[] = [];
  let dropped = 0;
  const lowerDesc = description.toLowerCase();
  for (const r of model) {
    const span = locate(description, r.text) ?? looseLocate(lowerDesc, r.text);
    if (span === null) {
      dropped += 1;
      continue;
    }
    let years = r.years;
    if (years !== null) {
      const from = description.lastIndexOf('\n', span.start) + 1;
      const toNl = description.indexOf('\n', span.end);
      const sentence = description.slice(from, toNl < 0 ? description.length : toNl);
      const words = [
        'zero',
        'one',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'ten',
      ];
      const found =
        new RegExp(`\\b${String(years)}\\s*\\+?\\s*(years?|yrs?)`, 'i').test(sentence) ||
        (years <= 10 &&
          new RegExp(
            `\\b${words[years] ?? '#'}\\s+(\\(\\d+\\)\\s+)?(\\+\\s*)?(years?|yrs?)`,
            'i',
          ).test(sentence));
      if (!found) years = null;
    }
    out.push({ ...r, years });
  }
  return { requirements: out, dropped };
}

/** Loose match: most content words of the item occur in the posting. */
function looseLocate(lowerDesc: string, text: string): { start: number; end: number } | null {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length > 2);
  if (words.length === 0) return null;
  const hit = words.filter((w) => lowerDesc.includes(w));
  if (hit.length / words.length < 0.7) return null;
  const at = lowerDesc.indexOf(hit[0] ?? '');
  return at < 0 ? null : { start: at, end: at + (hit[0]?.length ?? 0) };
}
