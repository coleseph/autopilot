/**
 * The support console's side of the terms register (T-953, docs/design/T-953.md D4): the grant, the
 * confirmation and its withdrawal. Every call is a `staff_terms_*` SECURITY DEFINER function that
 * checks the acting staff member itself; the console passes the id from its own session, never from
 * a request body. Split out of support.ts to keep that file within the lint budget.
 */
import { sql } from 'drizzle-orm';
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

export interface TermsStaffTx {
  /** Whether this active staff member holds the terms_confirmer grant. */
  termsConfirmer(staffId: string): Promise<boolean>;
  /** Admin only: gives or takes the grant; audited as terms.grant. Throws 42501 for a non-admin, P0002 for an unknown or disabled target. */
  grantTermsConfirmer(actorId: string, targetId: string, on: boolean): Promise<void>;
  /** Confirms one register entry's exact hash. Throws 42501 without the grant and a key, 23505 when that hash is already confirmed, 23514 for a bad hash, capacity or evidence. Returns the confirmation id. */
  confirmTerms(actorId: string, input: TermsConfirmInput): Promise<string>;
  /** Withdraws a confirmation (a confirmer or an admin). Throws P0002 when none is active with that id. */
  withdrawTerms(actorId: string, id: string): Promise<void>;
  /** Every confirmation, newest first (500 at most), for the /terms view. Confirmers and admins only. */
  listTermsConfirmations(actorId: string): Promise<TermsConfirmationRow[]>;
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

export function termsStaffTx(tx: Tx): TermsStaffTx {
  return {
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
  };
}
