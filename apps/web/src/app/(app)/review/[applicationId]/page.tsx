import {
  CERTIFY_HEADING,
  EMPLOYER_CONFIRM_LABEL,
  EMPLOYER_CONFIRM_SEND_LABEL,
  HANDOFF_DESKTOP,
  HANDOFF_PHONE,
  PLACEMENT_REASONS_HEADING,
  FIRST_COVER_NOTE,
  SEND_MOVED_ON,
  sendNote,
  type InAppSendView,
  UNSAVED_EDIT_BLOCK,
  UNSAVED_EDIT_WARNING,
} from '@autopilot/app-client/review';
import { ActionForm, Badge, Card, ErrorState, PageHeader, Textarea } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { UnsavedEditGuard } from '../../../../components/unsaved-edit-guard.js';
import { TurnOnAi } from '../../../../components/turn-on-ai.js';
import { getSession } from '../../../../lib/session.js';
import { ReviewUnavailableError, getReviewSource } from '../../../../review/source.js';
import {
  MAX_BULLET_CHARS,
  buildReviewView,
  type BulletView,
  type ReviewView,
} from '../../../../review/view.js';
import {
  approveAction,
  downloadResumeAction,
  editBulletAction,
  sendInAppAction,
  skipAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Review application' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ applicationId: string }>;
}

function Bullet({
  applicationId,
  bullet,
  clientKey,
  draftVersion,
}: {
  applicationId: string;
  bullet: BulletView;
  clientKey: string;
  draftVersion: number;
}) {
  const inputId = `edit-${bullet.path.replace(/[^a-z0-9]/gi, '-')}`;
  return (
    <li>
      <p>{bullet.text}</p>
      {bullet.issues.length > 0 ? (
        <ul aria-label="Problems with this line">
          {bullet.issues.map((i) => (
            <li key={i.code}>
              <Badge tone="attention">{i.severity === 'block' ? 'Fix needed' : 'Check'}</Badge>{' '}
              {i.text}
            </li>
          ))}
        </ul>
      ) : null}
      <details>
        <summary>Source facts ({bullet.sources.length})</summary>
        <ul>
          {bullet.sources.map((s) => (
            <li key={s.id}>{s.text}</li>
          ))}
        </ul>
      </details>
      <details>
        <summary>Edit this line</summary>
        <ActionForm
          action={editBulletAction}
          submitLabel="Check and save"
          variant="secondary"
          pendingText="Checking…"
        >
          <input type="hidden" name="applicationId" value={applicationId} />
          <input type="hidden" name="clientKey" value={clientKey} />
          <input type="hidden" name="draftVersion" value={draftVersion} />
          <input type="hidden" name="path" value={bullet.path} />
          <label htmlFor={inputId}>Text</label>
          <Textarea
            id={inputId}
            name="text"
            data-unsaved-guard=""
            defaultValue={bullet.text}
            maxLength={MAX_BULLET_CHARS}
            rows={3}
          />
        </ActionForm>
      </details>
    </li>
  );
}

/** Approve for a job on another system; where to submit it once approved (T-732 section 5). */
function ApproveOutside({ view }: { view: ReviewView }) {
  if (view.approved)
    return (
      <>
        <p role="status">Approved, ready to submit. Editing a line sends it back for review.</p>
        {/* Where to submit, by screen width only, never the user agent (T-732 §5). */}
        <p className="ap-phone-only">{HANDOFF_PHONE}</p>
        <p className="ap-desktop-only">{HANDOFF_DESKTOP}</p>
      </>
    );
  return (
    <>
      {view.approveBlocker !== null ? <p>{view.approveBlocker}</p> : null}
      <ActionForm
        action={approveAction}
        submitLabel="Approve and open in extension"
        pendingText="Approving…"
        disabled={!view.canApprove}
      >
        <DecisionFields view={view} />
        <EmployerConfirm warning={view.employerWarning} label={EMPLOYER_CONFIRM_LABEL} />
      </ActionForm>
    </>
  );
}

/** T-998 AC 9: the warning at the employer the person excluded; the press needs the tick then. */
function EmployerConfirm({ warning, label }: { warning: string | null; label: string }) {
  if (warning === null) return null;
  return (
    <p role="alert">
      {warning}
      <br />
      <label>
        <input type="checkbox" name="confirmEmployer" value="yes" /> {label}
      </label>
    </p>
  );
}

/** Send for a job an employer wrote in the app, with what the person certifies in full (T-969 D5). */
function SendInApp({ view, send }: { view: ReviewView; send: InAppSendView }) {
  return (
    <>
      <p>{sendNote(view.company)}</p>
      {send.certifications.length > 0 ? (
        <>
          <h3 id="certify-h">{CERTIFY_HEADING}</h3>
          <ul aria-labelledby="certify-h">
            {send.certifications.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {send.blocker !== null ? <p>{send.blocker}</p> : null}
      <ActionForm
        action={sendInAppAction}
        submitLabel="Send"
        pendingText="Sending…"
        disabled={send.blocker !== null}
      >
        <DecisionFields view={view} />
        <input type="hidden" name="formVersionId" value={send.formVersionId ?? ''} />
        <EmployerConfirm warning={view.employerWarning} label={EMPLOYER_CONFIRM_SEND_LABEL} />
      </ActionForm>
    </>
  );
}

/** One client key per rendered form, so a retry of the same press is the same decision. */
function DecisionFields({ view }: { view: ReviewView }) {
  return (
    <>
      <input type="hidden" name="applicationId" value={view.applicationId} />
      <input type="hidden" name="clientKey" value={crypto.randomUUID()} />
      <input type="hidden" name="draftVersion" value={view.draftVersion} />
    </>
  );
}

function Decide({ view }: { view: ReviewView }) {
  const { send } = view;
  if (send !== null && !send.waiting)
    return (
      <section aria-labelledby="decide-h">
        <h2 id="decide-h">Decide</h2>
        <p role="status">{SEND_MOVED_ON}</p>
        <p>
          <Link href={`/applications/${view.applicationId}`}>See where it is</Link>
        </p>
      </section>
    );
  return (
    <section aria-labelledby="decide-h">
      <h2 id="decide-h">Decide</h2>
      {send === null ? <ApproveOutside view={view} /> : <SendInApp view={view} send={send} />}
      <ActionForm
        action={skipAction}
        submitLabel="Skip"
        variant="secondary"
        pendingText="Skipping…"
      >
        <DecisionFields view={view} />
        <input type="hidden" name="reason" value="skip_other" />
      </ActionForm>
    </section>
  );
}

function ReviewBody({ view }: { view: ReviewView }) {
  const editKey = crypto.randomUUID();
  return (
    <>
      <PageHeader title={view.heading} />
      <UnsavedEditGuard warning={UNSAVED_EDIT_WARNING} block={UNSAVED_EDIT_BLOCK} />
      <div className="ap-review">
        {view.placementReasons.length > 0 ? (
          <section aria-labelledby="placement-h">
            <h2 id="placement-h">{PLACEMENT_REASONS_HEADING}</h2>
            <ul>
              {view.placementReasons.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <section aria-labelledby="posting-h">
          <h2 id="posting-h">What the posting asks for</h2>
          <ul>
            {view.requirements.map((r) => (
              <li key={r.text}>
                {r.text}{' '}
                <Badge tone={r.covered ? 'neutral' : 'attention'}>
                  {r.covered ? 'Covered' : 'Not covered'}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="resume-h">
          <h2 id="resume-h">Your tailored resume</h2>
          <p>Open &quot;Source facts&quot; under any line to see what backs it.</p>
          {view.summary ? (
            <ul>
              <Bullet
                applicationId={view.applicationId}
                bullet={view.summary}
                clientKey={editKey}
                draftVersion={view.draftVersion}
              />
            </ul>
          ) : null}
          {view.sections.map((s) => (
            <Card key={s.heading + s.period}>
              <h3>{s.heading}</h3>
              <p>{s.period}</p>
              <ul>
                {s.bullets.map((b) => (
                  <Bullet
                    key={b.path}
                    applicationId={view.applicationId}
                    bullet={b}
                    clientKey={editKey}
                    draftVersion={view.draftVersion}
                  />
                ))}
              </ul>
            </Card>
          ))}
          {view.skills.length > 0 ? <p>Skills: {view.skills.join(', ')}</p> : null}
        </section>
      </div>
      {view.coverLetter ? (
        <section aria-labelledby="cover-h">
          <h2 id="cover-h">Cover letter</h2>
          <p>{view.coverLetter.text}</p>
          <details>
            <summary>Source facts ({view.coverLetter.sources.length})</summary>
            <ul>
              {view.coverLetter.sources.map((s) => (
                <li key={s.id}>{s.text}</li>
              ))}
            </ul>
          </details>
          {view.coverLetter.firstApprovalPending ? (
            <p>{FIRST_COVER_NOTE}</p>
          ) : (
            <p role="status">
              Cover letter approved. Later letters for this profile will not ask again.
            </p>
          )}
        </section>
      ) : null}
      <section aria-labelledby="answers-h">
        <h2 id="answers-h">Application answers</h2>
        <table>
          <caption>Every answer and where it came from</caption>
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">Answer</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {view.answers.map((a) => (
              <tr key={a.fieldLabel}>
                <th scope="row">{a.fieldLabel}</th>
                <td>{a.display}</td>
                <td>
                  <Badge tone={a.needsYou ? 'attention' : 'neutral'}>{a.sourceLabel}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section aria-labelledby="download-h">
        <h2 id="download-h">Download resume</h2>
        <p>The tailored resume as a file, made from the lines above.</p>
        {(
          [
            ['pdf', 'Download resume (PDF)', 'Preparing PDF…'],
            ['docx', 'Download resume (DOCX)', 'Preparing DOCX…'],
          ] as const
        ).map(([format, label, pending]) => (
          <ActionForm
            key={format}
            action={downloadResumeAction}
            submitLabel={label}
            variant="secondary"
            pendingText={pending}
          >
            <input type="hidden" name="applicationId" value={view.applicationId} />
            <input type="hidden" name="format" value={format} />
          </ActionForm>
        ))}
      </section>
      <Decide view={view} />
    </>
  );
}

export default async function ReviewPage({ params }: Props) {
  const { applicationId } = await params;
  if (!UUID.test(applicationId)) notFound();
  try {
    const data = await getReviewSource().load(applicationId);
    if (!data) notFound();
    const aiAllowed = (await getSession())?.aiAllowed === true;
    return (
      <>
        {aiAllowed ? null : (
          <TurnOnAi what="New tailored resumes and cover letters are not written while AI is off. This draft can still be reviewed." />
        )}
        <ReviewBody view={buildReviewView(data)} />
      </>
    );
  } catch (err) {
    if (!(err instanceof ReviewUnavailableError)) throw err;
    return (
      <>
        <PageHeader title="Review application" />
        <ErrorState
          title="Review is not available yet"
          description="This screen is not connected to your applications yet. Nothing was changed."
        />
      </>
    );
  }
}
