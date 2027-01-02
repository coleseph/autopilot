/**
 * The support console's side of the terms register (T-953, docs/design/T-953.md D4): the grant, the
 * confirmation and its withdrawal. Every call is a `staff_terms_*` SECURITY DEFINER function that
 * checks the acting staff member itself; the console passes the id from its own session, never from
 * a request body. Split out of support.ts to keep that file within the lint budget.
 */
import { sql } from 'drizzle-orm';
import { TermsConfirmationSchema, type TermsConfirmation } from '@autopilot/contracts';
import { listFillSwitchesForStaff, type FillSwitchRow } from './fill-switches.js';
import type { Tx } from './tx.js';

export interface TermsConfirmInput {
  readonly system: string;
  readonly employer: string | null;
  readonly entryHash: string;
  readonly registerVersion: string;
  readonly capacity: 'owner' | 'counsel';
  readonly evidence: string;
}

export interface TermsConfirmationRow {
  readonly id: string;
  readonly system: string;
  readonly employer: string | null;
  readonly entryHash: string;
  readonly registerVersion: string;
  readonly capacity: 'owner' | 'counsel';
  readonly confirmedBy: string;
  readonly confirmedByEmail: string;
  readonly evidence: string;
  readonly createdAt: Date;
  readonly withdrawnAt: Date | null;
}

export interface TermsTaskRow {
  readonly id: string;
  readonly url: string;
  readonly kind: 'changed' | 'unreachable' | 'reread_due';
  /** The register entries the page backs, as `system` or `system/employer`. */
  readonly entries: readonly string[];
  readonly oldHash: string | null;
  readonly newHash: string | null;
  readonly openedAt: Date;
  readonly closedAt: Date | null;
  readonly closedByEmail: string | null;
  readonly note: string | null;
  /** The stored page text before and after a change; null once pruned or for any other kind. */
  readonly oldText: string | null;
  readonly newText: string | null;
}

export interface TermsStaffTx {
  /** Whether this active staff member holds the terms_confirmer grant. */
  termsConfirmer(staffId: string): Promise<boolean>;
  /** Admin only: gives or takes the grant; audited as terms.grant. Throws 42501 for a non-admin, P0002 for an unknown or disabled target. */
  grantTermsConfirmer(actorId: string, targetId: string, on: boolean): Promise<void>;
  /** Confirms one register entry's exact hash. Throws 42501 without the grant and a key, 23505 when that hash is already confirmed, 23514 for a bad hash, capacity or evidence. Returns the confirmation id. */
  confirmTerms(actorId: string, input: TermsConfirmInput): Promise<string>;
  /**
   * T-754: confirms one entry of the fill register ("we fill, you send"). The row has subject `fill`
   * and never counts for sending. Same grant and key as confirmTerms; 22023 for a system that is not
   * a person-sends one or a version that is not a fill register's.
   */
  confirmFillTerms(actorId: string, input: Omit<TermsConfirmInput, 'employer'>): Promise<string>;
  /** Withdraws a confirmation (a confirmer or an admin). Throws P0002 when none is active with that id. */
  withdrawTerms(actorId: string, id: string): Promise<void>;
  /** Every confirmation, newest first (500 at most), for the /terms view. Confirmers and admins only. */
  listTermsConfirmations(actorId: string): Promise<TermsConfirmationRow[]>;
  /** The confirmations that count right now: the rows SubmitGate reads (not withdrawn, confirmer active and still holding the grant). */
  listEffectiveTermsConfirmations(actorId: string): Promise<TermsConfirmation[]>;
  /** The open watcher tasks and the 20 newest closed ones (confirmers and admins only). */
  listTermsTasks(actorId: string): Promise<TermsTaskRow[]>;
  /** T-754: the per-system fill switches, read only. */
  listFillSwitches(actorId: string): Promise<FillSwitchRow[]>;
  /** Closes an open task with a note of 10 to 500 characters; audited as terms.close. Throws 42501 without the grant or a key, 23514 for a bad note, P0002 when none is open. Moves no entry and no confirmation. */
  closeTermsTask(actorId: string, id: string, note: string): Promise<void>;
}

type ListRow = {
  id: string;
  system: string;
  employer: string | null;
  entry_hash: string;
  register_version: string;
  capacity: 'owner' | 'counsel';
  confirmed_by: string;
  confirmed_by_email: string;
  evidence: string;
  created_at: Date;
  withdrawn_at: Date | null;
};

type TaskRow = {
  id: string;
  url: string;
  kind: TermsTaskRow['kind'];
  entries: string[];
  old_hash: string | null;
  new_hash: string | null;
  opened_at: Date;
  closed_at: Date | null;
  closed_by_email: string | null;
  note: string | null;
  old_text: string | null;
  new_text: string | null;
};

const toTask = (r: TaskRow): TermsTaskRow => ({
  id: r.id,
  url: r.url,
  kind: r.kind,
  entries: r.entries,
  oldHash: r.old_hash,
  newHash: r.new_hash,
  openedAt: new Date(r.opened_at),
  closedAt: r.closed_at === null ? null : new Date(r.closed_at),
  closedByEmail: r.closed_by_email,
  note: r.note,
  oldText: r.old_text,
  newText: r.new_text,
});

const toRow = (r: ListRow): TermsConfirmationRow => ({
  id: r.id,
  system: r.system,
  employer: r.employer,
  entryHash: r.entry_hash,
  registerVersion: r.register_version,
  capacity: r.capacity,
  confirmedBy: r.confirmed_by,
  confirmedByEmail: r.confirmed_by_email,
  evidence: r.evidence,
  createdAt: new Date(r.created_at),
  withdrawnAt: r.withdrawn_at === null ? null : new Date(r.withdrawn_at),
});

/** T-754: the two fill methods of the terms console, kept apart from the send ones. */
function fillStaffTx(tx: Tx): Pick<TermsStaffTx, 'confirmFillTerms' | 'listFillSwitches'> {
  return {
    async confirmFillTerms(actorId, i) {
      const res = await tx.execute<{ id: string }>(
        sql`select staff_fill_terms_confirm(${actorId}::uuid, ${i.system}, ${i.entryHash}, ${i.registerVersion}, ${i.capacity}, ${i.evidence}) as id`,
      );
      return res.rows[0]?.id ?? '';
    },
    listFillSwitches: (actorId) => listFillSwitchesForStaff(tx, actorId),
  };
}

export function termsStaffTx(tx: Tx): TermsStaffTx {
  return {
    ...fillStaffTx(tx),
    async termsConfirmer(staffId) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select staff_terms_confirmer(${staffId}::uuid) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
    async grantTermsConfirmer(actorId, targetId, on) {
      await tx.execute(
        sql`select staff_terms_grant(${actorId}::uuid, ${targetId}::uuid, ${on}::boolean)`,
      );
    },
    async confirmTerms(actorId, i) {
      const res = await tx.execute<{ id: string }>(
        sql`select staff_terms_confirm(${actorId}::uuid, ${i.system}, ${i.employer}, ${i.entryHash}, ${i.registerVersion}, ${i.capacity}, ${i.evidence}) as id`,
      );
      return res.rows[0]?.id ?? '';
    },
    async withdrawTerms(actorId, id) {
      await tx.execute(sql`select staff_terms_withdraw(${actorId}::uuid, ${id}::uuid)`);
    },
    async listTermsConfirmations(actorId) {
      const res = await tx.execute<ListRow>(
        sql`select * from staff_terms_confirmations(${actorId}::uuid)`,
      );
      return res.rows.map(toRow);
    },
    async listEffectiveTermsConfirmations(actorId) {
      const res = await tx.execute<{
        system: string;
        employer: string | null;
        entry_hash: string;
        capacity: string;
        confirmed_by: string;
      }>(sql`select * from staff_terms_effective(${actorId}::uuid)`);
      const out: TermsConfirmation[] = [];
      for (const r of res.rows) {
        const parsed = TermsConfirmationSchema.safeParse({
          system: r.system,
          employer: r.employer,
          entryHash: r.entry_hash,
          capacity: r.capacity,
          confirmedBy: r.confirmed_by,
          withdrawnAt: null,
        });
        if (parsed.success) out.push(parsed.data);
      }
      return out;
    },
    async listTermsTasks(actorId) {
      const res = await tx.execute<TaskRow>(sql`select * from staff_terms_tasks(${actorId}::uuid)`);
      return res.rows.map(toTask);
    },
    async closeTermsTask(actorId, id, note) {
      await tx.execute(sql`select staff_terms_close_task(${actorId}::uuid, ${id}::uuid, ${note})`);
    },
  };
}
