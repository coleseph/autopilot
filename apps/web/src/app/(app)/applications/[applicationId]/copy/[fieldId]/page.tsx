import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RevealedValue } from '../../../../../../components/copy-value.js';
import {
  NOT_MANUAL,
  loadCopySheet,
  revealCopyField,
} from '../../../../../../lib/copy-sheet-api.js';
import { NOT_MANUAL_TEXT, UUID } from '../../../../../../lib/copy-sheet-view.js';
import { failureText } from '../../../../../../lib/answers-view.js';
import { serverDeps } from '../../../../../../lib/server-api.js';
import { requestFieldCodeAction, verifyFieldCodeAction } from '../actions.js';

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
 * Shows one hidden copy-sheet answer (T-732 §4). The API answers only after a fresh step-up and
 * counts each showing against the hourly budget; without a step-up this page asks for one. The
 * value is in this response only: never in a URL (only ids are), never in client storage, and the
 * component clears it after two minutes.
 */
export default async function RevealFieldPage({ params, searchParams }: Props) {
  const { applicationId, fieldId } = await params;
  if (!UUID.test(applicationId) || !UUID.test(fieldId)) notFound();
  const q = await searchParams;
  const deps = await serverDeps();
  const sheet = await loadCopySheet(deps, applicationId);
  if (!sheet.ok && sheet.reason === 'not_found') notFound();
  const row =
    sheet.ok && sheet.value !== NOT_MANUAL
      ? sheet.value.rows.find((r) => r.fieldId === fieldId && r.kind === 'hidden')
      : undefined;
  const label = row?.label ?? 'Sensitive answer';
  const back = (
    <p>
      <Link className="ap-link-target" href={`/applications/${applicationId}/copy`}>
        Back to the copy sheet
      </Link>
    </p>
  );
  if (sheet.ok && sheet.value === NOT_MANUAL) {
    return (
      <>
        <h1>{label}</h1>
        <p>{NOT_MANUAL_TEXT}</p>
        {back}
      </>
    );
  }
  if (sheet.ok && row === undefined) notFound();
  // Without a fresh step-up the API refuses before its handler runs, so a plain visit reads
  // nothing and draws nothing from the hourly reveal budget; it only leads to the check below.
  const revealed = await revealCopyField(deps, applicationId, fieldId);
  if (revealed.ok && revealed.value !== NOT_MANUAL) {
    return (
      <>
        <h1>{label}</h1>
        <Card>
          <RevealedValue label={label} value={revealed.value.value} />
        </Card>
        {back}
      </>
    );
  }
  if (
    revealed.ok ||
    (revealed.reason !== 'step_up_required' && revealed.reason !== 'enroll_factor')
  ) {
    return (
      <>
        <h1>{label}</h1>
        <ErrorState
          title="Could not show this answer"
          description={revealed.ok ? NOT_MANUAL_TEXT : failureText(revealed.reason)}
        />
        {back}
      </>
    );
  }
  const challenge = one(q.challenge);
  const error = one(q.error);
  return (
    <>
      <h1>{label}</h1>
      {error === undefined ? null : <p role="alert">{failureText(error)}</p>}
      <StepUpCard
        applicationId={applicationId}
        fieldId={fieldId}
        label={label}
        challenge={challenge}
      />
      {back}
    </>
  );
}
