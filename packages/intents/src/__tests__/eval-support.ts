/** Loads the labelled set (fixtures/evals/intents) and scores the deterministic pipeline. */
import { readFileSync } from 'node:fs';
import { createMatcher, type ModelClassifier } from '../matcher.js';
import { createTrigramIndex } from '../similarity.js';
import { taxonomyExemplars } from '../exemplars.js';
import { TAXONOMY, isRisky } from '../taxonomy/index.js';

export interface LabelledQuestion {
  id: string;
  split: 'dev' | 'heldout';
  question: string;
  company: string;
  label: string;
}

export function loadLabelled(): LabelledQuestion[] {
  const url = new URL('../../../../fixtures/evals/intents/labelled.jsonl', import.meta.url);
  return readFileSync(url, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as LabelledQuestion);
}

export interface EvalReport {
  total: number;
  correct: number;
  accuracy: number;
  riskyFalseMatches: LabelledQuestion[];
  misses: { q: LabelledQuestion; got: string }[];
  byMethod: Record<string, number>;
}

export async function runEval(
  rows: readonly LabelledQuestion[],
  model?: ModelClassifier,
): Promise<EvalReport> {
  const matcher = createMatcher({
    taxonomy: TAXONOMY,
    index: createTrigramIndex(taxonomyExemplars(TAXONOMY)),
    ...(model ? { model } : {}),
  });
  const report: EvalReport = {
    total: rows.length,
    correct: 0,
    accuracy: 0,
    riskyFalseMatches: [],
    misses: [],
    byMethod: {},
  };
  for (const q of rows) {
    const m = await matcher.match(q.question, { companyName: q.company });
    const got = m.kind === 'matched' ? m.intent : 'unknown';
    const method = m.kind === 'matched' ? m.method : `unknown:${m.reason}`;
    report.byMethod[method] = (report.byMethod[method] ?? 0) + 1;
    if (got === q.label) report.correct += 1;
    else {
      report.misses.push({ q, got });
      if (got !== 'unknown' && isRisky(got)) report.riskyFalseMatches.push(q);
    }
  }
  report.accuracy = report.correct / report.total;
  return report;
}
