import { EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadBank, loadFactSource, loadImport } from '../../../lib/experience-api.js';
import {
  EXPERIENCE_NOTICE,
  decodeIssues,
  experienceFailure,
  toReview,
} from '../../../lib/experience-view.js';
import { isInProgress } from '../../../lib/resume-import-view.js';
import { isId } from '../../../lib/profiles-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import { TurnOnAi } from '../../../components/turn-on-ai.js';
import { getSession } from '../../../lib/session.js';
import { ImportForm, ImportStatus } from './import.js';
import { AddFact, EvidenceIdeas, FactRow, ItemCard, ItemForm } from './parts.js';

export const metadata: Metadata = { title: 'Experience' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}
const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

export default async function ExperiencePage({ searchParams }: Props) {
  const q = await searchParams;
  const deps = await serverDeps();
  const res = await loadBank(deps);
  const errors = decodeIssues(one(q.fe));
  const error = one(q.error);
  const notice = one(q.notice);
  const failedAt = one(q.at);
  const sourceId = one(q.source);
  const importId = one(q.import);
  const source =
    sourceId !== undefined && isId(sourceId) ? await loadFactSource(deps, sourceId) : null;
  // The import being watched (`?import=`), or the latest one while it is still running.
  const wanted = importId !== undefined && isId(importId) ? importId : null;
  const imp =
    res.ok && (wanted !== null || res.value.latestImportId !== null)
      ? await loadImport(deps, wanted ?? res.value.latestImportId ?? '')
      : null;
  const showImport =
    imp?.ok === true && (wanted !== null || isInProgress(imp.value.status)) ? imp.value : null;
  if (!res.ok) {
    return (
      <>
        <h1>Experience</h1>
        <ErrorState
          title="Could not load your experience"
          description={experienceFailure(res.reason)}
        />
      </>
    );
  }
  const bank = res.value;
  const aiAllowed = (await getSession())?.aiAllowed === true;
  const waiting = toReview(bank.items, bank.otherFacts);
  return (
    <>
      <h1>Experience</h1>
      <p>
        This is everything Autopilot is allowed to say about you. It only uses facts you have
        verified, and never one you mark &ldquo;never use&rdquo;. It will not invent experience.
      </p>
      {error !== undefined ? <p role="alert">{experienceFailure(error)}</p> : null}
      {error === undefined && notice !== undefined && Object.hasOwn(EXPERIENCE_NOTICE, notice) ? (
        <p role="status">{EXPERIENCE_NOTICE[notice]}</p>
      ) : null}
      {waiting > 0 ? (
        <p role="status">
          {waiting === 1 ? '1 fact needs' : `${String(waiting)} facts need`} your review. Read each
          one and verify it, edit it, or remove it.
        </p>
      ) : null}
      {showImport === null ? null : <ImportStatus imp={showImport} />}
      <section aria-labelledby="import-form-heading">
        <h2 id="import-form-heading">Import a resume</h2>
        <p>
          We read your resume and add the roles and facts we find. Every new fact waits for your
          review before Autopilot may use it.
        </p>
        <p>
          <Link href="/experience/start">I do not have a resume</Link>
        </p>
        {aiAllowed ? (
          <ImportForm />
        ) : (
          <TurnOnAi what="Reading your resume needs AI. You can still add facts by hand." />
        )}
      </section>
      {source === null ? null : (
        <section aria-labelledby="source-heading">
          <h2 id="source-heading">Where this came from</h2>
          {source.ok && source.value.status === 'available' ? (
            <p>
              {source.value.before}
              <mark>{source.value.quote}</mark>
              {source.value.after}
            </p>
          ) : source.ok ? (
            <p role="status">
              The resume text is kept for 24 hours after an import, so it can no longer be shown.
              This fact still records which import it came from.
            </p>
          ) : (
            <p role="alert">{experienceFailure(source.reason)}</p>
          )}
          <p>
            <Link href="/experience">Close</Link>
          </p>
        </section>
      )}
      <section aria-labelledby="items-heading">
        <h2 id="items-heading">Your roles, projects and education</h2>
        {bank.items.length === 0 ? (
          <EmptyState
            title="Your experience bank is empty"
            description="Add a job, a project or a school below, then add the facts that describe what you did."
          />
        ) : (
          <ul>
            {bank.items.map((i) => (
              <ItemCard key={i.id} item={i} errors={errors} failedAt={failedAt} />
            ))}
          </ul>
        )}
      </section>
      {bank.otherFacts.length === 0 ? null : (
        <section aria-labelledby="other-heading">
          <h2 id="other-heading">Other facts</h2>
          <ul>
            {bank.otherFacts.map((f) => (
              <FactRow key={f.id} fact={f} errors={errors} failedAt={failedAt} />
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="add-heading">
        <h2 id="add-heading">Add a role, project or school</h2>
        <EvidenceIdeas open={!bank.items.some((i) => i.kind === 'role')} />
        <ItemForm item={null} where="new-item" errors={failedAt === 'new-item' ? errors : {}} />
      </section>
      <section aria-labelledby="loose-heading">
        <h2 id="loose-heading">Add a fact that is not tied to a role</h2>
        <AddFact itemId={null} errors={errors} failedAt={failedAt} />
      </section>
    </>
  );
}
