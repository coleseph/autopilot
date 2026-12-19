/**
 * Company brief for an interview prep pack (T-601 design §7). Sources are only what we already
 * hold: this posting, up to four recent postings of the company and its registry row. One
 * `companyBrief` call with no retry; every kept claim is backed by a source it cites (`checkBrief`).
 * Any failure gives `unavailable` with a reason code, never an error, so the pack is still saved.
 */
import { checkBrief, type BriefClaim, type BriefSource } from '@autopilot/core';
import type { OtherPosting, PrepJob } from '@autopilot/db';
import { BRIEF_ROUTE_LIMITS, companyBrief, isLlmError, type Gateway } from '@autopilot/llm-gateway';

/** A bare hostname: no scheme, path, port, `@` or whitespace (registry data becomes a link). */
const BARE_HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/iu;

export type BriefOutcome = 'ready' | 'thin' | 'unavailable';
export type BriefReason = 'no_company' | 'no_sources' | 'refused' | 'over_budget' | 'failed';

export interface BriefInputs {
  readonly job: PrepJob;
  readonly others: readonly OtherPosting[];
  /** The user's name parts, in memory only: a claim naming the user is dropped. */
  readonly nameParts: readonly string[];
}

export interface SourceRef {
  readonly id: string;
  readonly kind: 'posting' | 'company';
  readonly jobId: string | null;
  readonly url: string | null;
  readonly title: string | null;
}

/** Brief sources (design §7.1): this posting, up to 4 recent postings, the registry row. */
export function briefSources(
  job: PrepJob,
  others: readonly OtherPosting[],
): { sent: (BriefSource & { title: string | null })[]; refs: SourceRef[] } {
  const sent: (BriefSource & { title: string | null })[] = [];
  const refs: SourceRef[] = [];
  const posting = job.descriptionText?.trim() ?? '';
  if (posting !== '') {
    sent.push({
      id: 's1',
      kind: 'posting',
      title: job.title.slice(0, 200),
      text: posting.slice(0, BRIEF_ROUTE_LIMITS.postingChars),
    });
    refs.push({
      id: 's1',
      kind: 'posting',
      jobId: job.jobId,
      url: job.canonicalUrl,
      title: job.title,
    });
  }
  others.slice(0, 4).forEach((o, i) => {
    const id = `s${String(i + 2)}`;
    sent.push({
      id,
      kind: 'posting',
      title: o.title.slice(0, 200),
      text: o.descriptionText.slice(0, BRIEF_ROUTE_LIMITS.otherChars),
    });
    refs.push({ id, kind: 'posting', jobId: o.jobId, url: o.canonicalUrl, title: o.title });
  });
  const c = job.company;
  if (c !== null) {
    const lines = [
      `Name: ${c.name}`,
      c.domain === null ? null : `Domain: ${c.domain}`,
      c.industry === null ? null : `Industry: ${c.industry}`,
      c.sizeBand === null ? null : `Size: ${c.sizeBand}`,
    ].filter((x): x is string => x !== null);
    sent.push({ id: 's6', kind: 'company', title: null, text: lines.join('\n') });
    refs.push({
      id: 's6',
      kind: 'company',
      jobId: null,
      url: c.domain !== null && BARE_HOST.test(c.domain) ? `https://${c.domain}` : null,
      title: c.name,
    });
  }
  return { sent, refs };
}

export async function draftCompanyBrief(
  gateway: Gateway,
  userId: string,
  l: BriefInputs,
  postingTerms: readonly string[],
): Promise<{
  status: BriefOutcome;
  reason: BriefReason | null;
  claims: readonly BriefClaim[];
  refs: SourceRef[];
}> {
  const company = l.job.company;
  if (company === null)
    return { status: 'unavailable', reason: 'no_company', claims: [], refs: [] };
  const { sent, refs } = briefSources(l.job, l.others);
  if (!sent.some((s) => s.kind === 'posting'))
    return { status: 'unavailable', reason: 'no_sources', claims: [], refs };
  let output;
  try {
    ({ output } = await gateway.run(
      companyBrief,
      { userId },
      { company: { name: company.name.slice(0, 200) }, sources: sent },
    ));
  } catch (err) {
    if (isLlmError(err, 'refused'))
      return { status: 'unavailable', reason: 'refused', claims: [], refs };
    if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable'))
      return { status: 'unavailable', reason: 'over_budget', claims: [], refs };
    if (isLlmError(err)) return { status: 'unavailable', reason: 'failed', claims: [], refs };
    throw err;
  }
  const checked = checkBrief(output.claims, {
    sources: sent,
    postingTerms,
    userNameParts: l.nameParts,
  });
  return { status: checked.status, reason: null, claims: checked.claims, refs };
}
