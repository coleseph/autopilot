/**
 * Who may be filled for on a hiring system where the person sends (T-754 D14, D15,
 * docs/design/T-754.md section 5, ADR-0040).
 *
 * - `fillSwitchAllows` is the values route's reader. It runs in the caller's user transaction, with
 *   no cache, and answers yes only when the switch allows this user AND the fill terms resolve for
 *   the switch's audience on the very register entry the switch was opened on. A missing row, an
 *   unknown system, an entry that changed since, or a confirmation that was withdrawn answers no.
 *   A throw goes to the caller, which must treat it as no (`fillAnswerOrClosed`).
 * - `setFillSwitch` is the one writer that opens a switch. It refuses to leave `nobody` until cole
 *   has answered the card on early saving, and unless the fill terms resolve for the audience today.
 *   The definer then checks the confirmation again, the own-account result and, for everyone, the
 *   deployed commit. Run the writers inside `withOpsTx`, with the operator taken from the staff
 *   session and never from a request body.
 * - A fill switch is not a send route. Nothing here reads or writes send_routes, and no answer from
 *   here is ever permission to send.
 * - Nothing here, and no seed, fixture or migration, records a result or opens a switch
 *   (fill-switches.test.ts greps for it).
 */
import { sql } from 'drizzle-orm';
import {
  FILL_AUDIENCES,
  PERSON_SENDS_SYSTEMS,
  type FillAudience,
  type FillTermsReason,
  type PersonSendsSystem,
} from '@autopilot/contracts';
import {
  FILL_EARLY_SAVING_DECIDED,
  FILL_TERMS_REGISTER,
  FILL_TERMS_REGISTER_VERSION,
  resolveFillTerms,
} from '@autopilot/core';
import type { Tx } from './tx.js';

export const FILL_CLOSE_REASONS = [
  'block_page',
  'tool_tagged',
  'checks_owner',
  'checks_everyone_day',
  'checks_everyone_week',
  'terms',
  'owner_changed',
  'operator',
] as const;
export type FillCloseReason = (typeof FILL_CLOSE_REASONS)[number];

export const FILL_PILOT_RESULTS = ['passed', 'blocked', 'tagged', 'unclear'] as const;
export type FillPilotResult = (typeof FILL_PILOT_RESULTS)[number];

/** The monitor's actor when a switch closes itself (D16, audited with actor system). */
export const FILL_MONITOR_ACTOR = 'system:fill_monitor';

export type FillRefusal = 'switch_off' | FillTermsReason;

export interface FillAnswer {
  readonly allowed: boolean;
  /** Why not, for the panel's one sentence. Absent when allowed. */
  readonly refusal?: FillRefusal;
}

export const FILL_CLOSED: FillAnswer = Object.freeze({ allowed: false, refusal: 'switch_off' });

/** What the register and the clock are; tests pass their own, production passes nothing. */
export interface FillTermsSource {
  readonly register?: { readonly version: string; readonly entries: readonly unknown[] };
  /** Today as an ISO date. */
  readonly today?: string;
}

function oneOf<T extends string>(list: readonly T[], value: string, what: string): T {
  if (!(list as readonly string[]).includes(value)) throw new Error(`unknown ${what}`);
  return value as T;
}

const STAFF = /^support:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function staffId(actor: string): string {
  const m = STAFF.exec(actor);
  if (m?.[1] === undefined) throw new Error('actor must be support:<uuid>');
  return m[1];
}

const isoToday = (): string => new Date().toISOString().slice(0, 10);

/** Live `fill` confirmations, as the resolver reads them. A `send` confirmation is never returned. */
export async function listActiveFillConfirmations(tx: Tx): Promise<unknown[]> {
  const res = await tx.execute<{
    system: string;
    entry_hash: string;
    capacity: string;
    confirmed_by: string;
  }>(sql`select * from terms_active_fill_confirmations()`);
  return res.rows.map((r) => ({
    subject: 'fill',
    system: r.system,
    entryHash: r.entry_hash,
    capacity: r.capacity,
    confirmedBy: r.confirmed_by,
    withdrawnAt: null,
  }));
}

async function termsFor(
  tx: Tx,
  system: PersonSendsSystem,
  audience: 'owner' | 'everyone',
  source: FillTermsSource,
) {
  return resolveFillTerms({
    system,
    audience,
    today: source.today ?? isoToday(),
    register: source.register ?? {
      version: FILL_TERMS_REGISTER_VERSION,
      entries: FILL_TERMS_REGISTER,
    },
    confirmations: await listActiveFillConfirmations(tx),
  });
}

/** May the signed-in user of `tx` be filled for on `system` now? Throws on a read error. */
export async function fillSwitchAllows(
  tx: Tx,
  system: PersonSendsSystem,
  source: FillTermsSource = {},
): Promise<FillAnswer> {
  oneOf(PERSON_SENDS_SYSTEMS, system, 'person-sends system');
  const res = await tx.execute<{
    allowed: boolean | null;
    audience: string | null;
    entry_hash: string | null;
  }>(sql`SELECT allowed, audience, entry_hash FROM app_fill_switch_allows(${system})`);
  const row = res.rows[0];
  if (row?.allowed !== true || (row.audience !== 'owner' && row.audience !== 'everyone'))
    return FILL_CLOSED;
  const terms = await termsFor(tx, system, row.audience, source);
  if (!terms.allowed) return { allowed: false, refusal: terms.reason };
  // The switch was opened on one exact entry. An entry edited since is unconfirmed for this switch.
  if (terms.entryHash === undefined || terms.entryHash !== row.entry_hash)
    return { allowed: false, refusal: 'fill_terms_unconfirmed' };
  return { allowed: true };
}

/** `fillSwitchAllows`, with any error read as off. */
export async function fillAnswerOrClosed(read: () => Promise<FillAnswer>): Promise<FillAnswer> {
  try {
    return await read();
  } catch {
    return FILL_CLOSED;
  }
}

interface OpsChange {
  /** `support:<staff uuid>`, from the staff session. */
  readonly actor: string;
  readonly traceId: string;
}

/**
 * Sets a switch. Leaving `nobody` needs cole's answer on early saving and fill terms that resolve
 * for the audience today; the definer checks the rest in the same call.
 */
export async function setFillSwitch(
  tx: Tx,
  change: OpsChange & { readonly system: PersonSendsSystem; readonly audience: FillAudience },
  source: FillTermsSource & { readonly earlySavingDecided?: boolean } = {},
): Promise<void> {
  const staff = staffId(change.actor);
  oneOf(PERSON_SENDS_SYSTEMS, change.system, 'person-sends system');
  oneOf(FILL_AUDIENCES, change.audience, 'audience');
  let entryHash: string | null = null;
  if (change.audience !== 'nobody') {
    if (!(source.earlySavingDecided ?? FILL_EARLY_SAVING_DECIDED))
      throw new Error('no fill switch opens before the early-saving card is answered');
    const terms = await termsFor(tx, change.system, change.audience, source);
    if (!terms.allowed || terms.entryHash === undefined)
      throw new Error(`the fill terms do not allow ${change.audience}: ${terms.reason}`);
    entryHash = terms.entryHash;
  }
  await tx.execute(
    sql`SELECT app_set_fill_switch(${change.system}, ${change.audience}, ${entryHash}, ${staff}::uuid, ${change.traceId})`,
  );
}

/** Closes a switch to `nobody`, by staff or by the monitor. Narrow only, audited. */
export async function closeFillSwitch(
  tx: Tx,
  change: {
    readonly system: PersonSendsSystem;
    readonly reason: FillCloseReason;
    /** `support:<staff uuid>` or `system:fill_monitor`. */
    readonly actor: string;
    readonly traceId: string;
  },
): Promise<void> {
  oneOf(PERSON_SENDS_SYSTEMS, change.system, 'person-sends system');
  oneOf(FILL_CLOSE_REASONS, change.reason, 'close reason');
  if (change.actor !== FILL_MONITOR_ACTOR) staffId(change.actor);
  await tx.execute(
    sql`SELECT app_close_fill_switch(${change.system}, ${change.reason}, ${change.actor}, ${change.traceId})`,
  );
}

/** Records the result of filling on our own vendor account (design section 9). Never an employer's. */
export async function recordFillPilot(
  tx: Tx,
  change: OpsChange & { readonly system: PersonSendsSystem; readonly result: FillPilotResult },
): Promise<void> {
  const staff = staffId(change.actor);
  oneOf(PERSON_SENDS_SYSTEMS, change.system, 'person-sends system');
  oneOf(FILL_PILOT_RESULTS, change.result, 'result');
  await tx.execute(
    sql`SELECT app_record_fill_pilot(${change.system}, ${change.result}, ${staff}::uuid, ${change.traceId})`,
  );
}

export interface FillSwitchRow {
  readonly system: PersonSendsSystem;
  readonly audience: FillAudience;
  readonly closedReason: FillCloseReason | null;
  readonly closedAt: Date | null;
  readonly changedAt: Date;
  readonly changedBy: string;
  readonly pilotPassed: boolean;
}

interface SwitchRecord {
  system: string;
  audience: string;
  closed_reason: string | null;
  closed_at: string | Date | null;
  changed_at: string | Date;
  changed_by: string;
  pilot_passed: boolean;
  [column: string]: unknown;
}

const toSwitchRow = (r: SwitchRecord): FillSwitchRow => ({
  system: oneOf(PERSON_SENDS_SYSTEMS, r.system, 'person-sends system'),
  audience: oneOf(FILL_AUDIENCES, r.audience, 'audience'),
  closedReason:
    r.closed_reason === null ? null : oneOf(FILL_CLOSE_REASONS, r.closed_reason, 'close reason'),
  closedAt: r.closed_at === null ? null : new Date(r.closed_at),
  changedAt: new Date(r.changed_at),
  changedBy: r.changed_by,
  pilotPassed: r.pilot_passed,
});

/** Every switch, for an operator. Read only. Run inside `withOpsTx`. */
export async function listFillSwitches(tx: Tx, who: OpsChange): Promise<FillSwitchRow[]> {
  const staff = staffId(who.actor);
  const res = await tx.execute<SwitchRecord>(
    sql`SELECT * FROM app_fill_switches(${staff}::uuid, ${who.traceId})`,
  );
  return res.rows.map(toSwitchRow);
}

/**
 * Every switch, for the support console's terms page. Read only: the console has no function that
 * changes a switch. The database refuses anyone who is not a confirmer or an admin.
 */
export async function listFillSwitchesForStaff(tx: Tx, actorId: string): Promise<FillSwitchRow[]> {
  const res = await tx.execute<SwitchRecord>(
    sql`SELECT * FROM staff_fill_switches(${actorId}::uuid)`,
  );
  return res.rows.map(toSwitchRow);
}
