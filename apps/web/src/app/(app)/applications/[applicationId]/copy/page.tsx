import { Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CopyButton } from '../../../../../components/copy-value.js';
import { NOT_MANUAL, loadCopySheet } from '../../../../../lib/copy-sheet-api.js';
import {
  HIDDEN_NOTE,
  NOT_MANUAL_TEXT,
  type SheetRow,
  UUID,
  safePostingUrl,
  summary,
} from '../../../../../lib/copy-sheet-view.js';
import { failureText } from '../../../../../lib/answers-view.js';
import { serverDeps } from '../../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Copy sheet', robots: { index: false } };
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

function RowCard({
  row: r,
  applicationId,
}: {
  readonly row: SheetRow;
  readonly applicationId: string;
}) {
  return (
    <Card>
      <h2>{r.label}</h2>
      {r.kind === 'text' ? (
        <>
          <p>{r.value}</p>
          <CopyButton label={r.label} value={r.value} />
        </>
      ) : r.kind === 'hidden' ? (
        <>
          <p>{HIDDEN_NOTE}</p>
          <Link
            className="ap-link-target"
            prefetch={false}
            href={`/applications/${applicationId}/copy/${r.fieldId}`}
          >
            Show {r.label}
          </Link>
        </>
      ) : r.kind === 'file' ? (
        <p>Upload your file {r.name} on the employer’s site.</p>
      ) : (
        <p>
          This still needs your answer.{' '}
          <Link className="ap-link-target" href="/">
            Answer it on Today
          </Link>
        </p>
      )}
    </Card>
  );
}

interface Props {
  readonly params: Promise<{ applicationId: string }>;
}

/**
 * The Manual-lane copy sheet (T-732 §6): the posting link and each prepared answer with a Copy
 * button, for a person who submits on the employer's site themselves. Sensitive answers are listed
 * by label only and open one at a time on their own page, behind a check that it is you.
 */
export default async function CopySheetPage({ params }: Props) {
  const { applicationId } = await params;
  if (!UUID.test(applicationId)) notFound();
  const res = await loadCopySheet(await serverDeps(), applicationId);
  const back = (
    <p>
      <Link className="ap-link-target" href={`/applications/${applicationId}`}>
        Back to the application
      </Link>
    </p>
  );
  if (!res.ok) {
    if (res.reason === 'not_found') notFound();
    return (
      <>
        <h1>Copy sheet</h1>
        <ErrorState title="Could not load the copy sheet" description={failureText(res.reason)} />
        {back}
      </>
    );
  }
  if (res.value === NOT_MANUAL) {
    return (
      <>
        <h1>Copy sheet</h1>
        <p>{NOT_MANUAL_TEXT}</p>
        {back}
      </>
    );
  }
  const sheet = res.value;
  const posting = safePostingUrl(sheet.postingUrl);
  return (
    <>
      <h1>
        Copy sheet: {sheet.title}, {sheet.company}
      </h1>
      <p>
        {posting === null ? (
          'This job has no link to open. Find it on the employer’s site.'
        ) : (
          <a className="ap-link-target" href={posting} target="_blank" rel="noopener noreferrer">
            Open the job posting (new tab)
          </a>
        )}
      </p>
      <p>{summary(sheet.rows)}</p>
      <ol>
        {sheet.rows.map((r) => (
          <li key={r.fieldId}>
            <RowCard row={r} applicationId={applicationId} />
          </li>
        ))}
      </ol>
      <p>
        When you have sent it, tap “I sent it myself” on the application page, or mark it from the
        browser extension.
      </p>
      {back}
    </>
  );
}
