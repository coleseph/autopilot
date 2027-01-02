/**
 * Every check between "published" and "listed" (T-968 D9, docs/design/T-968.md sections 4 and 5). Reads
 * one job as the listing store gave it and returns what a person has to look at; nothing here writes.
 * The embedder is the only thing that can fail, and a failure is thrown: the job then stays
 * `checking` and is tried again, so an outage delays a listing and never skips a check.
 */
import { UNCLEARABLE_HOLDS, type HoldCode } from '@autopilot/contracts/employer';
import { inferSeniority, scamScore } from '@autopilot/core';
import type { ListingFinding, ListingJob } from '@autopilot/db';
import {
  checkCompiledForm,
  descriptionAsks,
  nearVerdict,
  registerPlaces,
  RULE_EXAMPLES,
  type CompiledQuestion,
} from '@autopilot/intents';
import { cosine, type Embedder } from '@autopilot/llm-gateway';

export type Finding = ListingFinding & { readonly code: HoldCode };
type Vector = readonly number[];

/** Embeds job text only: what the employer publishes, never anything about a person. */
export interface QuestionVectors {
  examples(): Promise<readonly Vector[]>;
  of(texts: readonly string[]): Promise<readonly Vector[]>;
}

/** The register's examples are embedded once per process; a failed call is not remembered. */
export function questionVectors(embedder: Pick<Embedder, 'embed'>): QuestionVectors {
  let kept: Promise<readonly Vector[]> | null = null;
  const of = async (texts: readonly string[]) => {
    const { vectors } = await embedder.embed('jobText', { userId: null }, texts);
    if (vectors.length !== texts.length) throw new Error('a vector is missing');
    return vectors;
  };
  return {
    of,
    examples() {
      kept ??= of(RULE_EXAMPLES.map((e) => e.text)).catch((err: unknown) => {
        kept = null;
        throw err;
      });
      return kept;
    },
  };
}

/** What the lexicon and the register say; a flagged question passes only with the employer's reason. */
function registerFindings(q: CompiledQuestion, reasoned: readonly string[]): Finding[] {
  if (q.result.verdict === 'allow') return [];
  const blocked = q.result.verdict === 'block';
  if (!blocked && reasoned.includes(q.id)) return [];
  const code = blocked ? 'blocked_question' : 'flag_without_reason';
  return q.result.codes.map((rule) => ({ code, rule, field: q.id }));
}

/** The rewordings the lexicon misses (D5). */
async function nearFindings(
  questions: readonly CompiledQuestion[],
  places: readonly string[],
  reasoned: readonly string[],
  vectors: QuestionVectors,
): Promise<Finding[]> {
  if (questions.length === 0) return [];
  const examples = await vectors.examples();
  const mine = await vectors.of(questions.map((q) => q.text));
  return questions.flatMap((q, i): Finding[] => {
    const v = mine[i] ?? [];
    const near = nearVerdict(
      examples.map((e) => cosine(v, e)),
      places,
    );
    if (near === null || (near.kind === 'flagged' && reasoned.includes(q.id))) return [];
    // Publishing never asked for a reason here, so a flag found only this way is a person's call.
    const code = near.kind === 'blocked' ? 'blocked_question' : 'near_blocked_question';
    return [{ code, rule: near.rule, field: q.id }];
  });
}

function scamFindings(job: ListingJob, questions: readonly CompiledQuestion[]): Finding[] {
  const score = scamScore({
    title: job.title,
    // A payment ask in a question is as bad as one in the text.
    description: [...questions.map((q) => q.text), job.description].join('\n'),
    applyUrl: null,
    companyDomain: job.domain,
    boardAts: null,
    seniority: inferSeniority(job.title),
    compMin: job.payMinAnnual,
    compMax: job.payMaxAnnual,
    compPeriod: job.payPeriod,
    compCurrency: job.payCurrency,
  });
  return score.flagged ? score.signals.map((rule) => ({ code: 'scam_score', rule })) : [];
}

/** Everything a person has to look at before this job is listed; empty when it may be listed. */
export async function checkListing(
  job: ListingJob,
  input: { readonly nameInUse: boolean; readonly vectors: QuestionVectors },
): Promise<Finding[]> {
  const places = registerPlaces(job);
  const form = checkCompiledForm(job.version, places);
  const judged = form.custom.map((q) => ({ q, found: registerFindings(q, job.reasoned) }));
  const open = judged.filter((j) => j.q.result.verdict !== 'block').map((j) => j.q);
  const found: Finding[] = [
    ...(form.sound ? [] : [{ code: 'form_mismatch' as const }]),
    ...judged.flatMap((j) => j.found),
    ...(await nearFindings(open, places, job.reasoned, input.vectors)),
    ...descriptionAsks(job.description, places).map(({ rule }): Finding => ({
      code: 'description_asks_blocked',
      rule,
    })),
    ...scamFindings(job, form.custom),
    ...(input.nameInUse ? [{ code: 'company_name_in_use' as const }] : []),
  ];
  // Staff looked at this very text and form: what they cleared does not hold it a second time.
  const cleared = new Set<string>(job.cleared);
  return found.filter((f) => UNCLEARABLE_HOLDS.has(f.code) || !cleared.has(f.code));
}
