/**
 * What the outreach agent reads (T-604 sections 3, 4 and 8). Reads only, inside the caller's user
 * transaction (RLS); every query still names the user. Nothing here calls a model, the network or
 * writes. The agent's pure code decides eligibility and ranking (`eligibleProspects`).
 */
import { postingTermsFrom, type RequirementLike } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { onUnconfirmedBoard } from './board-visibility.js';
import type { Hmac } from './schema/columns.js';
import type { RoleBucket } from './contacts.js';
import type { Tx } from './tx.js';

/** At most this many candidate jobs are read per run (the agent then keeps the best five). */
export const MAX_PROSPECT_ROWS = 50;
const MAX_REQUIREMENTS = 5;

export interface ProspectRow {
  readonly jobId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly companyDomain: string | null;
  readonly title: string;
  readonly requirements: readonly string[];
  readonly matchStatus: 'scored' | 'knocked_out' | 'filtered';
  readonly fit: number;
  readonly postedAt: Date | null;
  readonly isOpen: boolean;
  readonly userIntent: boolean;
  readonly hasUserContact: boolean;
  /** This user's outreach agent crawled the company's pages after `crawledSince` (T-604 9d). */
  readonly crawledRecently: boolean;
}

const MATCH_STATUS = new Set(['scored', 'knocked_out', 'filtered']);

type ProspectDbRow = {
  job_id: string;
  company_id: string;
  company_name: string;
  company_domain: string | null;
  title: string;
  requirements: RequirementLike[] | null;
  status: string;
  fit: number;
  posted: string | null;
  closed: boolean;
  has_user_contact: boolean;
  crawled_recently: boolean;
};

const toProspect = (r: ProspectDbRow): ProspectRow => ({
  jobId: r.job_id,
  companyId: r.company_id,
  companyName: r.company_name,
  companyDomain: r.company_domain,
  title: r.title,
  requirements: postingTermsFrom(r.requirements ?? [])
    .slice(0, MAX_REQUIREMENTS)
    .map((t) => t.slice(0, 100)),
  matchStatus: r.status as ProspectRow['matchStatus'],
  fit: r.fit,
  postedAt: r.posted === null ? null : new Date(r.posted),
  isOpen: !r.closed,
  userIntent: true,
  hasUserContact: r.has_user_contact,
  crawledRecently: r.crawled_recently,
});

/**
 * The user's scored matches on jobs of a known company where the user has shown intent: an
 * application in any state but withdrawn, or a saved link that resolved to the job. Best fit per
 * job across profiles, at most `MAX_PROSPECT_ROWS`. `crawledRecently` marks a company this user's
 * outreach agent crawled after `crawledSince`.
 */
export async function loadProspectRows(
  tx: Tx,
  userId: string,
  opts: { readonly crawledSince: Date },
): Promise<ProspectRow[]> {
  const res = await tx.execute<ProspectDbRow>(sql`
    WITH intent AS (
      SELECT a.job_id FROM applications a
       WHERE a.user_id = ${userId} AND a.job_id IS NOT NULL AND a.state <> 'withdrawn'
      UNION
      SELECT s.resolved_job_id FROM saved_links s
       WHERE s.user_id = ${userId} AND s.resolved_job_id IS NOT NULL
    ),
    best AS (
      SELECT DISTINCT ON (m.job_id) m.job_id, m.status, m.score
        FROM matches m
       WHERE m.user_id = ${userId} AND m.score IS NOT NULL
         AND m.job_id IN (SELECT job_id FROM intent)
       ORDER BY m.job_id, (m.status = 'scored') DESC, m.score DESC
    )
    SELECT b.job_id, j.company_id, c.name AS company_name, c.domain AS company_domain, j.title,
           (SELECT e.requirements FROM job_enrichments e
             WHERE e.content_hash = j.content_hash
             ORDER BY e.enrichment_version DESC LIMIT 1) AS requirements,
           b.status, b.score AS fit,
           coalesce(j.posted_at, j.first_seen_at)::text AS posted,
           (j.closed_at IS NOT NULL) AS closed,
           EXISTS (SELECT 1 FROM contacts k
                    WHERE k.user_id = ${userId} AND k.source = 'user'
                      AND (k.company_id = j.company_id
                           OR k.job_id IN (SELECT o.id FROM jobs o
                                            WHERE o.company_id = j.company_id))) AS has_user_contact,
           EXISTS (SELECT 1 FROM outreach_crawls oc
                    WHERE oc.user_id = ${userId} AND oc.company_id = j.company_id
                      AND oc.crawled_at > ${opts.crawledSince.toISOString()}::timestamptz)
             AS crawled_recently
      FROM best b
      JOIN jobs j ON j.id = b.job_id
      JOIN companies c ON c.id = j.company_id
     -- T-894 D5: a company nobody confirmed is not looked up for people to write to.
     WHERE NOT ${onUnconfirmedBoard('j')}
     ORDER BY b.score DESC, b.job_id
     LIMIT ${MAX_PROSPECT_ROWS}`);
  return res.rows.flatMap((r) => (MATCH_STATUS.has(r.status) ? [toProspect(r)] : []));
}

export interface OutreachContactRow {
  readonly id: string;
  readonly name: string | null;
  readonly roleTitle: string | null;
  readonly email: string | null;
  readonly bucket: RoleBucket;
}

type ContactDbRow = {
  id: string;
  name: string;
  role_title: string | null;
  email: string | null;
  role_bucket: RoleBucket | null;
};

const toContact = (r: ContactDbRow): OutreachContactRow => ({
  id: r.id,
  name: r.name === '' ? null : r.name,
  roleTitle: r.role_title,
  email: r.email,
  // A contact the user added without a role is asked about the role, never pitched.
  bucket: r.role_bucket ?? 'role_address',
});

/**
 * The user's own contacts at a company that are not marked suppressed. A contact the user added
 * names a job rather than a company (`contacts.add`), so a contact counts when either its company
 * or its job's company is this one.
 */
export async function loadUserContactsAt(
  tx: Tx,
  userId: string,
  companyId: string,
): Promise<OutreachContactRow[]> {
  const res = await tx.execute<ContactDbRow>(sql`
    SELECT id, name, role_title, email, role_bucket FROM contacts
     WHERE user_id = ${userId} AND source = 'user' AND suppressed = false
       AND (company_id = ${companyId}
            OR job_id IN (SELECT id FROM jobs WHERE company_id = ${companyId}))
     ORDER BY created_at, id`);
  return res.rows.map(toContact);
}

/** Contacts of this user with these address hashes (after `persistCandidates`), not suppressed. */
export async function loadContactsByHash(
  tx: Tx,
  userId: string,
  hashes: readonly Hmac[],
): Promise<OutreachContactRow[]> {
  if (hashes.length === 0) return [];
  const list = sql.join(
    hashes.map((h) => sql`${Buffer.from(h)}::bytea`),
    sql`, `,
  );
  const res = await tx.execute<ContactDbRow>(sql`
    SELECT id, name, role_title, email, role_bucket FROM contacts
     WHERE user_id = ${userId} AND email_hash IN (${list}) AND suppressed = false
     ORDER BY created_at, id`);
  return res.rows.map(toContact);
}

export interface SenderRow {
  readonly displayName: string | null;
  readonly email: string;
}

/** The user's name and sign-in address, for the note's signature (code adds it, never the model). */
export async function loadSenderRow(tx: Tx, userId: string): Promise<SenderRow | null> {
  const res = await tx.execute<{
    display_name: string | null;
    legal_name: string | null;
    email: string;
  }>(sql`SELECT display_name, legal_name, email FROM users WHERE id = ${userId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return { displayName: r.display_name ?? r.legal_name, email: r.email };
}

/** The user's banned phrases (T-209 voice profile); empty when none. */
export async function loadBannedPhrases(tx: Tx, userId: string): Promise<string[]> {
  const res = await tx.execute<{ banned_phrases: string[] | null }>(sql`
    SELECT banned_phrases FROM voice_profile
     WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 1`);
  return res.rows[0]?.banned_phrases ?? [];
}
