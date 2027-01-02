import {
  EMPLOYER_CONFIRM_LABEL,
  HANDOFF_DESKTOP,
  HANDOFF_PHONE,
  PLACEMENT_REASONS_HEADING,
  FIRST_COVER_NOTE,
  NO_COVER_PLACE_NOTE,
  UNSAVED_EDIT_BLOCK,
  UNSAVED_EDIT_WARNING,
  SEND_TEXT,
  sendModel,
  type SendModel,
} from '@autopilot/app-client/review';
import { ActionForm, Badge, Card, ErrorState, PageHeader, Textarea } from '@autopilot/ui';
import type { Metadata } from 'next';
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
  sendAction,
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

/**
 * T-1011: Send from here. Shown only when the server offers it. Each statement is the employer's
 * own words with an empty box: nothing is ticked for the person.
 */
function SendSection({ view, send }: { view: ReviewView; send: SendModel & { hash: string } }) {
  const sendKey = crypto.randomUUID();
  return (
    <section aria-labelledby="send-h">
      <h2 id="send-h">{SEND_TEXT.heading}</h2>
      <p>{SEND_TEXT.lead}</p>
      <ActionForm
        action={sendAction}
        submitLabel={SEND_TEXT.button}
        pendingText="Sending…"
        disabled={!view.canApprove}
      >
        <input type="hidden" name="applicationId" value={view.applicationId} />
        <input type="hidden" name="clientKey" value={sendKey} />
        <input type="hidden" name="draftVersion" value={view.draftVersion} />
        <input type="hidden" name="viewHash" value={send.hash} />
        {send.statements.length > 0 ? <p>{SEND_TEXT.statementsLead}</p> : null}
        {send.statements.map((s) => (
          <fieldset key={s.key}>
            <legend className="ap-visually-hidden">Statement to agree to</legend>
            <blockquote>
              {s.text.split(/\n{2,}/u).map((part, i) => (
                <p key={i}>{part}</p>
              ))}
            </blockquote>
            {s.options.length > 0 ? <p>Choices on the form: {s.options.join(', ')}</p> : null}
            <label>
              <input type="checkbox" name="agree" value={s.key} required />
              {SEND_TEXT.agree}
            </label>
          </fieldset>
        ))}
      </ActionForm>
    </section>
  );
}

function ReviewBody({
  view,
  send,
}: {
  view: ReviewView;
  send: (SendModel & { hash: string }) | null;
}) {
  const editKey = crypto.randomUUID();
  const approveKey = crypto.randomUUID();
  const skipKey = crypto.randomUUID();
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
      ) : view.noCoverPlace ? (
        <section aria-labelledby="cover-h">
          <h2 id="cover-h">Cover letter</h2>
          <p>{NO_COVER_PLACE_NOTE}</p>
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
        {view.secondAddressNote === null ? null : <p>{view.secondAddressNote}</p>}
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
      {send !== null && send.offered && !view.approved ? (
        <SendSection view={view} send={send} />
      ) : send?.notice != null && !view.approved ? (
        <section aria-labelledby="send-h">
          <h2 id="send-h">{SEND_TEXT.heading}</h2>
          <p>{send.notice}</p>
        </section>
      ) : null}
      <section aria-labelledby="decide-h">
        <h2 id="decide-h">Decide</h2>
        {send?.pressed === true ? (
          <p role="status">{SEND_TEXT.pressed}</p>
        ) : view.approved ? (
          <>
            <p role="status">Approved, ready to submit. Editing a line sends it back for review.</p>
            {/* Where to submit, by screen width only, never the user agent (T-732 §5). */}
            <p className="ap-phone-only">{HANDOFF_PHONE}</p>
            <p className="ap-desktop-only">{HANDOFF_DESKTOP}</p>
          </>
        ) : (
          <>
            {view.approveBlocker !== null ? <p>{view.approveBlocker}</p> : null}
            <ActionForm
              action={approveAction}
              submitLabel="Approve and open in extension"
              pendingText="Approving…"
              disabled={!view.canApprove}
            >
              <input type="hidden" name="applicationId" value={view.applicationId} />
              <input type="hidden" name="clientKey" value={approveKey} />
              <input type="hidden" name="draftVersion" value={view.draftVersion} />
              {view.employerWarning === null ? null : (
                <p role="alert">
                  {view.employerWarning}
                  <br />
                  <label>
                    <input type="checkbox" name="confirmEmployer" value="yes" />{' '}
                    {EMPLOYER_CONFIRM_LABEL}
                  </label>
                </p>
              )}
            </ActionForm>
          </>
        )}
        <ActionForm
          action={skipAction}
          submitLabel="Skip"
          variant="secondary"
          pendingText="Skipping…"
        >
          <input type="hidden" name="applicationId" value={view.applicationId} />
          <input type="hidden" name="clientKey" value={skipKey} />
          <input type="hidden" name="reason" value="skip_other" />
        </ActionForm>
      </section>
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
    const view = buildReviewView(data);
    // T-1011: no boxes are ticked on a fresh page, so the model starts with no agreement.
    const offer = await getReviewSource().sendOffer(applicationId);
    const send =
      offer === null
        ? null
        : { ...sendModel(offer, [], view.canApprove), hash: offer.viewHash ?? '' };
    return (
      <>
        {aiAllowed ? null : (
          <TurnOnAi what="New tailored resumes and cover letters are not written while AI is off. This draft can still be reviewed." />
        )}
        <ReviewBody view={view} send={send} />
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
