import { AppError, type VoiceProfileOut } from '@autopilot/contracts';
import {
  buildVoiceContext,
  cleanUserPhrases,
  extractStyleFeatures,
  GLOBAL_BANNED_PHRASES,
  type StyleFeatures,
  type VoiceContext,
} from '@autopilot/core';
import { voiceProfile, type Tx } from '@autopilot/db';
import { eq, sql } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { VoiceService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

interface Row {
  styleFeatures: StyleFeatures | null;
  bannedPhrases: string[];
}

async function load(tx: Tx, userId: string): Promise<Row> {
  const [row] = await tx.select().from(voiceProfile).where(eq(voiceProfile.userId, userId));
  return {
    styleFeatures: (row?.styleFeatures as StyleFeatures | null | undefined) ?? null,
    bannedPhrases: row?.bannedPhrases ?? [],
  };
}

/** One row per user; the advisory lock makes concurrent first writes create it once. */
async function save(tx: Tx, userId: string, patch: Partial<Row>): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`voice:${userId}`}, 0))`);
  const [row] = await tx
    .select({ id: voiceProfile.id })
    .from(voiceProfile)
    .where(eq(voiceProfile.userId, userId));
  const values = {
    ...(patch.styleFeatures !== undefined ? { styleFeatures: patch.styleFeatures } : {}),
    ...(patch.bannedPhrases !== undefined ? { bannedPhrases: patch.bannedPhrases } : {}),
  };
  if (row) await tx.update(voiceProfile).set(values).where(eq(voiceProfile.id, row.id));
  else await tx.insert(voiceProfile).values({ userId, ...values });
}

function view(row: Row): VoiceProfileOut {
  return {
    styleFeatures: row.styleFeatures,
    userBannedPhrases: row.bannedPhrases,
    globalBannedPhrases: [...GLOBAL_BANNED_PHRASES],
  };
}

export function createVoiceService(): VoiceService {
  return {
    async get(tx, userId) {
      return view(await load(db(tx), userId));
    },
    async putBannedPhrases(tx, userId, phrases) {
      let cleaned: string[];
      try {
        cleaned = cleanUserPhrases(phrases);
      } catch (err) {
        throw new AppError('invalid_request', (err as Error).message, [
          { path: 'phrases', code: 'out_of_range' },
        ]);
      }
      await save(db(tx), userId, { bannedPhrases: cleaned });
      return view(await load(db(tx), userId));
    },
    async putSamples(tx, userId, samples) {
      // Only derived numbers are stored; the sample text is dropped after extraction.
      await save(db(tx), userId, { styleFeatures: extractStyleFeatures(samples) });
      return view(await load(db(tx), userId));
    },
    async deleteSamples(tx, userId) {
      await save(db(tx), userId, { styleFeatures: null });
      return view(await load(db(tx), userId));
    },
    async context(tx, userId): Promise<VoiceContext> {
      const row = await load(db(tx), userId);
      return buildVoiceContext(row.styleFeatures, row.bannedPhrases);
    },
  };
}
