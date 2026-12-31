/**
 * The support console's side of sign-up invitations (T-991). Every call is a `staff_invite_*`
 * SECURITY DEFINER function that checks the acting staff member and audits a change. Which staff
 * account may reach these at all is the console's deploy configuration.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface InviteRow {
  readonly id: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly cancelledAt: Date | null;
}

export interface InviteStaffTx {
  /** Stores one code's keyed hash. Returns when it expires. */
  createInvite(actorId: string, input: { id: string; codeHash: Uint8Array }): Promise<Date>;
  /** Throws P0002 when no unused, uncancelled code has that id. */
  cancelInvite(actorId: string, id: string): Promise<void>;
  /** Newest first, 500 at most. Never the hash, and never who used a code. */
  listInvites(actorId: string): Promise<InviteRow[]>;
}

type ListRow = {
  id: string;
  created_at: Date | string;
  expires_at: Date | string;
  used_at: Date | string | null;
  cancelled_at: Date | string | null;
};

const date = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

export function inviteStaffTx(tx: Tx): InviteStaffTx {
  return {
    async createInvite(actorId, i) {
      const res = await tx.execute<{ at: Date | string }>(
        sql`select staff_invite_create(${actorId}::uuid, ${i.id}::uuid, ${Buffer.from(i.codeHash)}) as at`,
      );
      return new Date(res.rows[0]?.at ?? Number.NaN);
    },
    async cancelInvite(actorId, id) {
      await tx.execute(sql`select staff_invite_cancel(${actorId}::uuid, ${id}::uuid)`);
    },
    async listInvites(actorId) {
      const res = await tx.execute<ListRow>(sql`select * from staff_invite_list(${actorId}::uuid)`);
      return res.rows.map((r) => ({
        id: r.id,
        createdAt: new Date(r.created_at),
        expiresAt: new Date(r.expires_at),
        usedAt: date(r.used_at),
        cancelledAt: date(r.cancelled_at),
      }));
    },
  };
}
