import {
  CERTIFY_HEADING,
  EMPLOYER_CONFIRM_LABEL,
  EMPLOYER_CONFIRM_SEND_LABEL,
  HANDOFF_DESKTOP,
  HANDOFF_PHONE,
  SEND_MOVED_ON,
  SEND_TEXT,
  sendNote,
  type InAppSendView,
  type SendModel,
} from '@autopilot/app-client/review';
import { ActionForm } from '@autopilot/ui';
import Link from 'next/link';
import type { ReviewView } from '../../../../review/view.js';
import { approveAction, sendAction, sendInAppAction, skipAction } from './actions.js';

/** What the Send section of T-1011 shows, with the hash of the screen a press covers. */
export type PressSendModel = SendModel & { readonly hash: string };

/**
 * T-1011: Send from here. Shown only when the server offers it. Each statement is the employer's
 * own words with an empty box: nothing is ticked for the person.
 */
function SendSection({ view, send }: { view: ReviewView; send: PressSendModel }) {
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

/** The Send section of T-1011, or the one line that says why it is not offered here. */
export function PressSend({ view, send }: { view: ReviewView; send: PressSendModel }) {
  if (view.approved) return null;
  if (send.offered) return <SendSection view={view} send={send} />;
  if (send.notice === null) return null;
  return (
    <section aria-labelledby="send-h">
      <h2 id="send-h">{SEND_TEXT.heading}</h2>
      <p>{send.notice}</p>
    </section>
  );
}

/** Approve for a job on another system; where to submit it once approved (T-732 section 5). */
function ApproveOutside({ view, pressed }: { view: ReviewView; pressed: boolean }) {
  if (pressed) return <p role="status">{SEND_TEXT.pressed}</p>;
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

export function Decide({ view, pressed }: { view: ReviewView; pressed: boolean }) {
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
      {send === null ? (
        <ApproveOutside view={view} pressed={pressed} />
      ) : (
        <SendInApp view={view} send={send} />
      )}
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
