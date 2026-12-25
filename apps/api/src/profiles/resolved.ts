import {
  capAllowance,
  resolveAllSettings,
  resolveForProfile,
  type IntentInfo,
  type IntentRule,
  type RiskClass,
  type Sensitivity,
  type StoredAnswer,
} from '@autopilot/core';
import {
  answers,
  loadEntitlements,
  profileAnswerOverrides,
  questionIntents,
  userSettings,
  users,
  type profiles,
  type Tx,
} from '@autopilot/db';
import { eq } from 'drizzle-orm';
import { loadCapUsage } from './usage';
import type { ResolvedView } from './types';

type IntentRow = typeof questionIntents.$inferSelect;

/** Fail closed on missing classification: unknown rule is account-only, unknown risk is risky, unknown sensitivity is S3. */
export function intentInfo(row: IntentRow): IntentInfo {
  const rule: IntentRule =
    row.inheritanceRule === 'profile_overridable' || row.inheritanceRule === 'user_only'
      ? row.inheritanceRule
      : 'account_only';
  const risk: RiskClass = row.riskClass === 'standard' ? 'standard' : 'risky';
  const sensitivity: Sensitivity =
    row.sensitivity === 'S0' || row.sensitivity === 'S1' || row.sensitivity === 'S2'
      ? row.sensitivity
      : 'S3';
  return { key: row.key, rule, risk, sensitivity };
}

const USER_FIELD_BY_INTENT: Record<string, 'legalName' | 'email' | 'phone' | undefined> = {
  legal_name: 'legalName',
  email: 'email',
  phone: 'phone',
};

function latestPerKey(rows: IntentRow[]): IntentRow[] {
  const best = new Map<string, IntentRow>();
  for (const r of rows) {
    const cur = best.get(r.key);
    if (!cur || (r.version ?? 0) > (cur.version ?? 0)) best.set(r.key, r);
  }
  return [...best.values()].sort((a, b) => a.key.localeCompare(b.key));
}

type AnswerRow = typeof answers.$inferSelect;
type OverrideRow = typeof profileAnswerOverrides.$inferSelect;

const stored = (r: {
  id: string;
  confirmedAt: Date | null;
  source?: string | null;
}): StoredAnswer => ({
  ref: r.id,
  confirmedAt: r.confirmedAt,
  source: r.source === 'pack' || r.source === 'composed' ? r.source : 'user',
});

/** How one intent resolves for this profile, and its key when a profile override is ignored. */
function resolveIntent(
  row: typeof questionIntents.$inferSelect,
  override: OverrideRow | undefined,
  ans: AnswerRow | undefined,
  user: typeof users.$inferSelect | undefined,
): { entry: ResolvedView['intents'][number]; ignored?: string } {
  const info = intentInfo(row);
  const userField = USER_FIELD_BY_INTENT[info.key];
  const accountRef =
    userField && user?.[userField]
      ? `users.${userField}`
      : ans && (ans.value ?? ans.encValue)
        ? ans.id
        : undefined;
  const res = resolveForProfile({
    intent: info,
    ...(accountRef ? { account: { ref: accountRef } } : {}),
    ...(override && (override.value ?? override.encValue)
      ? { profileOverride: stored({ ...override, source: 'user' }) }
      : {}),
    ...(ans && (ans.value ?? ans.encValue) ? { userAnswer: stored(ans) } : {}),
    canCompose: false, // composition arrives with T-404
  });
  const entry = {
    key: info.key,
    rule: info.rule,
    kind: res.kind,
    ...(res.kind === 'needs_you' ? { reason: res.reason } : {}),
  };
  const ignored = override && info.rule !== 'profile_overridable' ? info.key : undefined;
  return ignored === undefined ? { entry } : { entry, ignored };
}

/** Effective settings, remaining allowance and per-intent resolution kinds. Never returns answer values. */
export async function resolvedView(
  tx: Tx,
  userId: string,
  profile: typeof profiles.$inferSelect,
  now: Date,
): Promise<ResolvedView> {
  // One query at a time: a transaction has one client (T-807).
  const intentRows = await tx.select().from(questionIntents);
  const overrideRows = await tx
    .select()
    .from(profileAnswerOverrides)
    .where(eq(profileAnswerOverrides.profileId, profile.id));
  const answerRows = await tx.select().from(answers).where(eq(answers.userId, userId));
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  const [settings] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId));
  const usage = await loadCapUsage(tx, userId, profile.id, now);
  const plan = await loadEntitlements(tx, userId);
  const effective = resolveAllSettings(
    {
      autonomy: profile.autonomy as 'manual' | 'one_tap' | 'auto' | null,
      dailyCap: profile.dailyCap,
      weeklyCap: profile.weeklyCap,
      fitThreshold: profile.fitThreshold,
    },
    {
      defaultAutonomy: (settings?.defaultAutonomy as 'manual' | 'one_tap' | 'auto' | null) ?? null,
    },
  );
  const overrideByIntent = new Map(overrideRows.map((o) => [o.intentId, o]));
  const answerByIntent = new Map(answerRows.map((a) => [a.intentId, a]));

  const intents: ResolvedView['intents'] = [];
  const ignored: string[] = [];
  for (const row of latestPerKey(intentRows)) {
    const r = resolveIntent(row, overrideByIntent.get(row.id), answerByIntent.get(row.id), user);
    if (r.ignored !== undefined) ignored.push(r.ignored);
    intents.push(r.entry);
  }
  return {
    settings: effective,
    allowance: capAllowance(
      { dailyCap: effective.dailyCap, weeklyCap: effective.weeklyCap },
      usage.profile,
      usage.user,
      // Plan limits (T-508) can only lower the hard ceilings.
      { hardDaily: plan.dailyCap, hardWeekly: plan.weeklyCap },
    ),
    intents,
    ignoredOverrides: ignored,
  };
}
