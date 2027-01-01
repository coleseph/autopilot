/**
 * Global incident kill switches (T-510 CO-8, docs/runbooks/incident-response.md). Each switch is
 * a `feature_flags` row whose `default_value` is JSON `true` while it is on. Per-user overrides
 * are never read, so no user can turn a switch off for themselves. Readers fail closed: a read
 * error counts as on (for `start_chat`, which opens something, as off). Only an operator turns a switch, through `setGlobalSwitch` under the
 * `ops_switch` scope, and every change writes an audit row.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** The switches that exist. Anything else is refused, so a typo cannot create a dead switch. */
export const GLOBAL_SWITCH_KEYS = [
  /** Every agent: no new run starts, running runs stop at the next step, nothing is approved. */
  'agents.kill.all',
  'agents.kill.follow_up',
  'agents.kill.outreach',
  'agents.kill.content',
  'agents.kill.portfolio',
  /** The Auto lane: nothing is submitted without the user's tap (T-409 reads it at SubmitGate). */
  'auto.kill',
  /** T-934: no native push (APNs, FCM) is sent; web push is unaffected. The workers read it before each native send. */
  'notify.native_push.kill',
  /** T-933: hide the app's purchase links (Upgrade, Manage payment) on iOS. On, or unreadable, means hidden; works without a release. */
  'billing.links.off.ios',
  /** T-933: the same for Android. */
  'billing.links.off.android',
  /**
   * T-863: opens the start page's API to visitors without an account. The one key here that opens
   * something: while it is off, missing or unreadable, `/v1/start` is a 404.
   */
  'start_chat',
  /** T-1016: the forwarder sends nothing. Everything waits; sign-in mail and released mail wait too. */
  'mail.forward.kill',
] as const;
export type GlobalSwitchKey = (typeof GLOBAL_SWITCH_KEYS)[number];

export function isGlobalSwitchKey(key: string): key is GlobalSwitchKey {
  return (GLOBAL_SWITCH_KEYS as readonly string[]).includes(key);
}

/** On when any of `keys` is on. Fails closed: a read error throws to the caller, who treats it as on. */
export async function anySwitchOn(tx: Tx, keys: readonly GlobalSwitchKey[]): Promise<boolean> {
  if (keys.length === 0) return false;
  const list = sql.join(
    keys.map((k) => sql`${k}`),
    sql`, `,
  );
  const res = await tx.execute<{ on: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM feature_flags
       WHERE key IN (${list}) AND default_value = 'true'::jsonb
    ) AS on`);
  return res.rows[0]?.on === true;
}

/**
 * The global `auto.kill` switch (T-510 CO-8), read in the caller's transaction. This is the
 * reader behind SubmitGate's `autoKilled` and the T-409 attempt API's `autoKilled(tx)` port. A
 * user override never counts. Callers treat a throw as on.
 */
export function isAutoKilled(tx: Tx): Promise<boolean> {
  return anySwitchOn(tx, ['auto.kill']);
}

export interface SwitchChange {
  readonly key: GlobalSwitchKey;
  readonly on: boolean;
  /** `support:<staff uuid>`: the operator who turned it. */
  readonly actor: string;
  readonly traceId: string;
}

/**
 * Turns a switch on or off. Run inside `withOpsTx` (role `autopilot_ops`): the write and its audit
 * row happen in `app_set_global_flag`, the only writer of `feature_flags` (migration 0047).
 */
export async function setGlobalSwitch(tx: Tx, change: SwitchChange): Promise<void> {
  if (!isGlobalSwitchKey(change.key)) throw new Error('unknown global switch');
  await setGlobalFlag(tx, change.key, change.on, change.actor, change.traceId);
}

/** Calls the definer writer. Validates the actor here too, so a bad call fails before the database. */
export async function setGlobalFlag(
  tx: Tx,
  key: string,
  value: boolean | string | null,
  actor: string,
  traceId: string,
): Promise<void> {
  const m = /^support:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(actor);
  if (m?.[1] === undefined) throw new Error('actor must be support:<uuid>');
  await tx.execute(
    sql`SELECT app_set_global_flag(${key}, ${JSON.stringify(value)}::jsonb, ${m[1]}::uuid, ${traceId})`,
  );
}

/**
 * The lowest browser-extension version the API accepts (T-510 CO-8). Kept in the `feature_flags`
 * row of this key as a JSON string; no row, or JSON null, means no minimum.
 */
export const EXTENSION_MIN_VERSION_KEY = 'extension.min_version';
const VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){0,3}$/;

/** The current minimum, or null. A malformed stored value throws (callers fail closed). */
export async function getExtensionMinVersion(tx: Tx): Promise<string | null> {
  const res = await tx.execute<{ v: unknown }>(sql`
    SELECT default_value AS v FROM feature_flags WHERE key = ${EXTENSION_MIN_VERSION_KEY}`);
  const v = res.rows[0]?.v ?? null;
  if (v === null) return null;
  if (typeof v !== 'string' || !VERSION_RE.test(v)) throw new Error('bad extension.min_version');
  return v;
}

export interface MinVersionChange {
  /** Dotted integers, or null to remove the minimum. */
  readonly version: string | null;
  /** `support:<staff uuid>`: the operator who set it. */
  readonly actor: string;
  readonly traceId: string;
}

/**
 * Sets or clears the minimum. Run inside `withOpsTx` (role `autopilot_ops`): the write and its audit
 * row happen in `app_set_global_flag`, which checks the version format again (migration 0047).
 */
export async function setExtensionMinVersion(tx: Tx, change: MinVersionChange): Promise<void> {
  if (change.version !== null && !VERSION_RE.test(change.version))
    throw new Error('version must be dotted integers');
  await setGlobalFlag(tx, EXTENSION_MIN_VERSION_KEY, change.version, change.actor, change.traceId);
}

/**
 * The lowest phone-app version the API accepts, per platform (T-914). One `feature_flags` row per
 * platform, `mobile.min_version.ios` and `mobile.min_version.android`, each a JSON string; no row,
 * or JSON null, means no minimum for that platform.
 */
export const MOBILE_PLATFORMS = ['ios', 'android'] as const;
export type MobilePlatformKey = (typeof MOBILE_PLATFORMS)[number];
const mobileMinVersionKey = (platform: MobilePlatformKey): string =>
  `mobile.min_version.${platform}`;

export type MobileMinVersions = Readonly<Record<MobilePlatformKey, string | null>>;

/** Both minimums in one read. A malformed stored value throws (callers fail closed). */
export async function getMobileMinVersions(tx: Tx): Promise<MobileMinVersions> {
  const keys = MOBILE_PLATFORMS.map(mobileMinVersionKey);
  const res = await tx.execute<{ k: string; v: unknown }>(sql`
    SELECT key AS k, default_value AS v FROM feature_flags
     WHERE key IN (${sql.join(
       keys.map((k) => sql`${k}`),
       sql`, `,
     )})`);
  const out: Record<MobilePlatformKey, string | null> = { ios: null, android: null };
  for (const p of MOBILE_PLATFORMS) {
    const v = res.rows.find((r) => r.k === mobileMinVersionKey(p))?.v ?? null;
    if (v === null) continue;
    if (typeof v !== 'string' || !VERSION_RE.test(v))
      throw new Error(`bad ${mobileMinVersionKey(p)}`);
    out[p] = v;
  }
  return out;
}

export interface MobileMinVersionChange extends MinVersionChange {
  readonly platform: MobilePlatformKey;
}

/**
 * Sets or clears one platform's minimum. Run inside `withOpsTx` (role `autopilot_ops`): the write
 * and its audit row happen in `app_set_global_flag`, which checks the key and format again
 * (migration 0100). This is the only writer.
 */
export async function setMobileMinVersion(tx: Tx, change: MobileMinVersionChange): Promise<void> {
  if (!(MOBILE_PLATFORMS as readonly string[]).includes(change.platform))
    throw new Error('platform must be ios or android');
  if (change.version !== null && !VERSION_RE.test(change.version))
    throw new Error('version must be dotted integers');
  await setGlobalFlag(
    tx,
    mobileMinVersionKey(change.platform),
    change.version,
    change.actor,
    change.traceId,
  );
}
