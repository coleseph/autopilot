import type { TraceOrigin } from '@autopilot/db';
/**
 * The taxonomy as catalog rows (question_intents + intent_lexicon), the seed that writes them,
 * and the review run that promotes exemplars. Both run in the intent_catalog system scope.
 */
import {
  appendIntentExemplar,
  insertIntentVersion,
  listExemplarCandidates,
  type DataAccess,
  type IntentVersionRow,
} from '@autopilot/db';
import { createLexicon } from './lexicon.js';
import { normalizeQuestion } from './normalize.js';
import {
  decidePromotion,
  ESTABLISHED_AFTER_DAYS,
  ESTABLISHED_MIN_OBSERVATIONS,
  type PromotionDecision,
} from './review.js';
import { TAXONOMY, TAXONOMY_VERSION } from './taxonomy/index.js';
import type { IntentDef } from './types.js';

export function catalogRows(taxonomy: readonly IntentDef[] = TAXONOMY): IntentVersionRow[] {
  return taxonomy.map((d) => ({
    key: d.key,
    version: TAXONOMY_VERSION,
    label: d.label,
    riskClass: d.risk,
    sensitivity: d.sensitivity,
    answerType: d.answerType,
    inheritanceRule: d.rule,
    exemplars: d.exemplars.map((e) => normalizeQuestion(e)),
    lexicon: [
      ...d.lexicon.phrases.map((pattern) => ({ pattern, kind: 'phrase' as const })),
      ...(d.lexicon.unless ?? []).map((pattern) => ({ pattern, kind: 'unless' as const })),
      ...(d.lexicon.overrides ?? []).map((pattern) => ({ pattern, kind: 'overrides' as const })),
    ],
  }));
}

export interface SystemCaller {
  readonly trace: TraceOrigin;
}

export async function seedIntentCatalog(db: DataAccess, caller: SystemCaller): Promise<number> {
  const rows = catalogRows();
  return db.withSystemTx(
    { scope: 'intent_catalog', reason: 'policy', trace: caller.trace },
    async (tx) => {
      let inserted = 0;
      for (const row of rows) if (await insertIntentVersion(tx, row)) inserted += 1;
      return inserted;
    },
  );
}

export interface ReviewOutcome {
  readonly intent: string;
  readonly text: string;
  readonly decision: PromotionDecision;
  readonly newVersion: number | null;
}

/** Consensus promotions only; reviewer approvals come through the admin tool with reviewedBy set. */
export async function runConsensusPromotion(
  db: DataAccess,
  caller: SystemCaller & {
    readonly now: Date;
    readonly intentKeyById: ReadonlyMap<string, string>;
  },
): Promise<ReviewOutcome[]> {
  const lexicon = createLexicon(TAXONOMY);
  const establishedBefore = new Date(caller.now.getTime() - ESTABLISHED_AFTER_DAYS * 86_400_000);
  return db.withSystemTx(
    { scope: 'intent_catalog', reason: 'policy', trace: caller.trace },
    async (tx) => {
      const candidates = await listExemplarCandidates(tx, {
        establishedBefore,
        minObservations: ESTABLISHED_MIN_OBSERVATIONS,
        minAccounts: 2,
        limit: 200,
      });
      const out: ReviewOutcome[] = [];
      for (const c of candidates) {
        const intent = caller.intentKeyById.get(c.intentId) ?? '';
        const decision = decidePromotion(
          {
            intent,
            normalizedText: c.normalizedText,
            establishedAccounts: c.establishedAccounts,
            reviewedBy: null,
          },
          TAXONOMY,
          lexicon,
        );
        const newVersion = decision.promote
          ? await appendIntentExemplar(tx, intent, c.normalizedText)
          : null;
        out.push({ intent, text: c.normalizedText, decision, newVersion });
      }
      return out;
    },
  );
}
