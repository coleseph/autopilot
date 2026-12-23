import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadResolved } from '../../../../../lib/profiles-api.js';
import {
  NOTICE_TEXT,
  RESOLUTION_TEXT,
  decodeIssues,
  failureText,
  intentLabel,
  isId,
} from '../../../../../lib/profiles-view.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { Field, describedBy } from '../../field.js';
import { clearOverrideAction, saveOverrideAction } from '../../pref-actions.js';

export const metadata: Metadata = { title: 'Answers for this profile' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly params: Promise<{ profileId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}
const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

export default async function AnswersPage({ params, searchParams }: Props) {
  const { profileId } = await params;
  if (!isId(profileId)) notFound();
  const q = await searchParams;
  const res = await loadResolved(await serverDeps(), profileId);
  if (!res.ok && res.reason === 'not_found') notFound();
  const errors = decodeIssues(one(q.fe));
  const error = one(q.error);
  const notice = one(q.notice);
  const failed = one(q.q);
  const back = (
    <p>
      <Link href={`/profiles/${profileId}`}>Back to this profile</Link>
    </p>
  );
  if (!res.ok) {
    return (
      <>
        <h1>Answers for this profile</h1>
        <ErrorState title="Could not load answers" description={failureText(res.reason)} />
        {back}
      </>
    );
  }
  const rows = res.value.intents.filter((i) => i.rule === 'profile_overridable');
  return (
    <>
      <h1>Answers for this profile</h1>
      {back}
      {error !== undefined ? <p role="alert">{failureText(error)}</p> : null}
      {error === undefined && notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice) ? (
        <p role="status">{NOTICE_TEXT[notice]}</p>
      ) : null}
      <p>
        By default every profile gives the answers from your account. Here you can give a different
        answer to one question for this profile only. Saved answers are never shown again; you can
        replace or clear them.
      </p>
      {rows.length === 0 ? (
        <EmptyState
          title="Nothing to override"
          description="No question allows a different answer per profile yet."
        />
      ) : (
        <ul>
          {rows.map((r) => {
            const id = `ov-${r.key}`;
            const err = failed === r.key ? errors.value : undefined;
            return (
              <li key={r.key}>
                <h2>{intentLabel(r.key)}</h2>
                <p>
                  {RESOLUTION_TEXT[r.kind] ?? 'Answered from your account.'}{' '}
                  {r.kind === 'profile_override' ? <Badge tone="neutral">Overridden</Badge> : null}
                </p>
                <form action={saveOverrideAction} noValidate>
                  <input type="hidden" name="profileId" value={profileId} />
                  <input type="hidden" name="intentKey" value={r.key} />
                  <Field id={id} label={`Answer for ${intentLabel(r.key)}`} error={err}>
                    <textarea
                      id={id}
                      name="value"
                      rows={2}
                      maxLength={4000}
                      aria-invalid={err === undefined ? undefined : true}
                      aria-describedby={describedBy(id, false, err)}
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="secondary"
                    aria-label={`Save answer: ${intentLabel(r.key)}`}
                  >
                    Save
                  </Button>
                </form>
                {r.kind === 'profile_override' ? (
                  <form action={clearOverrideAction}>
                    <input type="hidden" name="profileId" value={profileId} />
                    <input type="hidden" name="intentKey" value={r.key} />
                    <Button
                      type="submit"
                      variant="secondary"
                      aria-label={`Clear answer: ${intentLabel(r.key)}`}
                    >
                      Clear
                    </Button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
