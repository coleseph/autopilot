/**
 * What the job mail gate asks the database (T-1013 section 3.1, T-1014). A Lambda bundles this file, so
 * it is a subpath of its own that brings nothing else of the package along. The login behind it may
 * run two functions and read no table, so there is no user and no row-level policy to set here.
 */
import pg from 'pg';
import { z } from 'zod';
import { awsIamToken } from './pool-auth.js';

const AddressRow = z.object({
  /** Null for an address that is gone and only its hash is left (T-1016 section 8). */
  way: z.enum(['application', 'forwarding']).nullable(),
  state: z.enum(['active', 'paused', 'forward_only', 'closed']),
  jobs_hashes: z.array(z.string()),
  mailbox_hash: z.string().nullable(),
  setup_open: z.boolean(),
});

interface MailGateRecord {
  readonly way: 'application' | 'forwarding' | null;
  readonly state: 'active' | 'paused' | 'forward_only' | 'closed';
  readonly jobsHashes: readonly string[];
  readonly mailboxHash: string | null;
  readonly setupOpen: boolean;
}

interface MailGateStore {
  /** What we know of an address by its hash, or null. Names no person and no mailbox. */
  find(addressHash: string): Promise<MailGateRecord | null>;
  /** One request for a bounce to a closed address; false when a limit or a repeat says no (T-1016 section 8). */
  askBounce(request: { sesId: string; to: string; senderHash: string }): Promise<boolean>;
  /** One forwarded copy was dropped; `ownMailbox` when the person's own mailbox provably sent it. */
  countDrop(addressHash: string, ownMailbox: boolean): Promise<void>;
}

/** The store of a running gate, which can log in before the first message comes. */
interface OpenMailGateStore extends MailGateStore {
  ready(): Promise<void>;
}

/** The two questions, over anything that runs SQL. */
export function mailGateStore(db: {
  query(sql: string, values: unknown[]): Promise<{ rows: unknown[] }>;
}): MailGateStore {
  return {
    async find(addressHash) {
      const { rows } = await db.query(
        'SELECT way, state, jobs_hashes, mailbox_hash, setup_open FROM app_mail_gate($1)',
        [addressHash],
      );
      if (rows.length === 0) return null;
      const row = AddressRow.parse(rows[0]);
      return {
        way: row.way,
        state: row.state,
        jobsHashes: row.jobs_hashes,
        mailboxHash: row.mailbox_hash,
        setupOpen: row.setup_open,
      };
    },
    async askBounce(request) {
      const { rows } = await db.query('SELECT app_mail_gate_bounce($1, $2, $3) AS asked', [
        request.sesId,
        request.to,
        request.senderHash,
      ]);
      return (rows[0] as { asked?: boolean } | undefined)?.asked === true;
    },
    async countDrop(addressHash, ownMailbox) {
      await db.query('SELECT app_mail_gate_drop($1, $2)', [addressHash, ownMailbox]);
    },
  };
}

/**
 * One connection, kept while the instance lives: instances are few, so a flood of mail cannot use
 * up the database's connections. An IAM token in place of a password, over verified TLS.
 */
export function openMailGateStore(options: {
  readonly host: string;
  readonly user: string;
  readonly region: string;
  readonly sslCa: string;
  readonly timeoutMs: number;
  /** Joining the network, the token, TLS and the login together. */
  readonly connectMs: number;
}): OpenMailGateStore {
  const { host, user, region, timeoutMs } = options;
  const pool = new pg.Pool({
    host,
    port: 5432,
    user,
    database: 'autopilot',
    password: () => awsIamToken({ hostname: host, port: 5432, username: user, region }),
    ssl: { ca: options.sslCa, rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: options.connectMs,
    statement_timeout: timeoutMs,
    query_timeout: timeoutMs,
    idleTimeoutMillis: 60_000,
  });
  // A server that closes an idle connection is no reason to crash; the next message reconnects.
  pool.on('error', () => undefined);
  return {
    ...mailGateStore(pool),
    async ready() {
      (await pool.connect()).release();
    },
  };
}
