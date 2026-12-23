import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RevealField } from '../../../../../../components/copy-value.js';
import { NOT_MANUAL, loadCopySheet } from '../../../../../../lib/copy-sheet-api.js';
import { HIDDEN_NOTE, NOT_MANUAL_TEXT, UUID } from '../../../../../../lib/copy-sheet-view.js';
import { failureText } from '../../../../../../lib/answers-view.js';
import { serverDeps } from '../../../../../../lib/server-api.js';
import { requestFieldCodeAction, revealFieldAction, verifyFieldCodeAction } from '../actions.js';

export const metadata: Metadata = { title: 'Sensitive answer', robots: { index: false } };
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

interface Props {
  readonly params: Promise<{ applicationId: string; fieldId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function StepUpCard(p: {
  readonly applicationId: string;
  readonly fieldId: string;
  readonly label: string;
  readonly challenge: string | undefined;
}) {
  const { applicationId, fieldId, label, challenge } = p;
  return (
    <Card>
      <p>Showing a sensitive answer needs a recent check that it is you.</p>
      {challenge === undefined ? (
        <form action={requestFieldCodeAction}>
          <input type="hidden" name="applicationId" value={applicationId} />
          <input type="hidden" name="fieldId" value={fieldId} />
          <Button type="submit">Check it is me</Button>
        </form>
      ) : (
        <form action={verifyFieldCodeAction}>
          <input type="hidden" name="applicationId" value={applicationId} />
          <input type="hidden" name="fieldId" value={fieldId} />
          <input type="hidden" name="challenge" value={challenge} />
          <label>
            Code from your authenticator app{' '}
            <input
              name="code"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              autoComplete="one-time-code"
              required
            />
          </label>
          <Button type="submit">Show {label}</Button>
        </form>
      )}
    </Card>
  );
}

/**
 * One hidden copy-sheet answer (T-732 §4). This page never reads the value: it renders the label
 * and a "Show" button, and the value is read by a server action on that tap only (a POST), so it
 * is never in this document, a reload or prefetch spends nothing, and each audited read is a
 * deliberate tap. When the API wants a fresh step-up the button sends the person to `?stepup=1`,
 * which shows the code box; after the check they tap "Show" again.
 */
export default async function RevealFieldPage({ params, searchParams }: Props) {
  const { applicationId, fieldId } = await params;
  if (!UUID.test(applicationId) || !UUID.test(fieldId)) notFound();
  const q = await searchParams;
  const sheet = await loadCopySheet(await serverDeps(), applicationId);
  if (!sheet.ok && sheet.reason === 'not_found') notFound();
  const row =
    sheet.ok && sheet.value !== NOT_MANUAL
      ? sheet.value.rows.find((r) => r.fieldId === fieldId && r.kind === 'hidden')
      : undefined;
  const label = row?.label ?? 'Sensitive answer';
  const page = `/applications/${applicationId}/copy/${fieldId}`;
  const back = (
    <p>
      <Link className="ap-link-target" href={`/applications/${applicationId}/copy`}>
        Back to the copy sheet
      </Link>
    </p>
  );
  if (!sheet.ok || sheet.value === NOT_MANUAL) {
    return (
      <>
        <h1>{label}</h1>
        {sheet.ok ? (
          <p>{NOT_MANUAL_TEXT}</p>
        ) : (
          <ErrorState title="Could not load this answer" description={failureText(sheet.reason)} />
        )}
        {back}
      </>
    );
  }
  if (row === undefined) notFound();
  const challenge = one(q.challenge);
  const error = one(q.error);
  const stepUp = challenge !== undefined || one(q.stepup) === '1' || error !== undefined;
  return (
    <>
      <h1>{label}</h1>
      {error === undefined ? null : <p role="alert">{failureText(error)}</p>}
      {stepUp ? (
        <StepUpCard
          applicationId={applicationId}
          fieldId={fieldId}
          label={label}
          challenge={challenge}
        />
      ) : (
        <Card>
          <p>{HIDDEN_NOTE}</p>
          <RevealField
            label={label}
            reveal={revealFieldAction.bind(null, applicationId, fieldId)}
            stepUpHref={`${page}?stepup=1`}
          />
        </Card>
      )}
      {back}
    </>
  );
}
