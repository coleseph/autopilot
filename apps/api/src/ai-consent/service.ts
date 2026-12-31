import {
  AI_CONSENT_VERSION,
  AppError,
  aiConsentState,
  currentDisclosure,
  type AiConsentClient,
  type AiConsentView,
} from '@autopilot/contracts';
import {
  clearReranks,
  readAiConsent,
  requestMatchRefresh,
  withdrawAiConsent,
  writeAiConsent,
  type AiConsentRecord,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { AiConsentService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const CLIENT_REASON = {
  web: 'client_web',
  ios: 'client_ios',
  android: 'client_android',
} as const satisfies Record<AiConsentClient, string>;

function viewOf(record: AiConsentRecord): AiConsentView {
  return {
    version: AI_CONSENT_VERSION,
    disclosure: currentDisclosure(),
    answer: record.answer,
    answeredVersion: record.version,
    answeredAt: record.at === null ? null : record.at.toISOString(),
  };
}

/**
 * Consent routes' service (T-924 sections 4 and 7). Every change and its audit row commit in the
 * caller's one transaction. The audit row carries the version (target `v<n>`), the client (reason)
 * and the trace id (taken from the active span by writeAudit), and never the disclosure text.
 */
/**
 * T-979 D8: a model's words about a person do not outlive their consent. Stored rerank answers go,
 * and the next match run writes the plain score again.
 */
async function dropModelAnswers(tx: UserTx, userId: string): Promise<void> {
  await clearReranks(db(tx), userId);
  await requestMatchRefresh(db(tx), userId, 'all');
}

export function createAiConsentService(): AiConsentService {
  const audit = (
    tx: UserTx,
    userId: string,
    action: 'ai_consent.grant' | 'ai_consent.decline' | 'ai_consent.withdraw',
    client: AiConsentClient,
  ) =>
    writeAudit(db(tx), {
      userId,
      actor: `user:${userId}`,
      action,
      target: { type: 'ai_consent', id: `v${String(AI_CONSENT_VERSION)}` },
      reason: CLIENT_REASON[client],
    });

  return {
    async view(tx, userId) {
      return viewOf(await readAiConsent(db(tx), userId));
    },

    async status(tx, userId) {
      const record = await readAiConsent(db(tx), userId);
      const state = aiConsentState(record);
      return {
        ask: state.ask,
        answer: record.answer,
        version: AI_CONSENT_VERSION,
        allowed: state.allowed,
      };
    },

    async record(tx, userId, input) {
      // Nobody can grant text they were not shown: the client echoes the version it rendered.
      if (input.version !== AI_CONSENT_VERSION) {
        throw new AppError('conflict', 'The disclosure changed; reload and read it again', [
          { path: 'version', code: 'stale_disclosure' },
        ]);
      }
      const at = new Date();
      if (!(await writeAiConsent(db(tx), userId, input.answer, input.version, at))) {
        throw new AppError('not_found', 'Not found');
      }
      // Matches made without the model get their vector recall and rerank on the next run.
      if (input.answer === 'granted') await requestMatchRefresh(db(tx), userId, 'all');
      else await dropModelAnswers(tx, userId);
      await audit(
        tx,
        userId,
        input.answer === 'granted' ? 'ai_consent.grant' : 'ai_consent.decline',
        input.client,
      );
      return viewOf({ answer: input.answer, version: input.version, at });
    },

    async withdraw(tx, userId, client) {
      const at = new Date();
      const out = await withdrawAiConsent(db(tx), userId, AI_CONSENT_VERSION, at);
      if (!out.written) throw new AppError('not_found', 'Not found');
      await dropModelAnswers(tx, userId);
      await audit(tx, userId, 'ai_consent.withdraw', client);
      return {
        ...viewOf({ answer: 'declined', version: AI_CONSENT_VERSION, at }),
        stopped: [...currentDisclosure().without],
      };
    },
  };
}
