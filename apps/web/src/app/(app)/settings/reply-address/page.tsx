import { EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadReplyAddress } from '../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { chooseAction, rejectionAction, resumeAction } from './actions.js';

export const metadata: Metadata = { title: 'Address for employers' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const NOTICES: Readonly<Record<string, string>> = {
  rejections: 'Saved. Rejections will reach you the way you chose.',
  resumed: 'Forwarding is on again.',
  saved:
    'Saved. New applications use it. Applications already prepared keep the address they have.',
  wait: 'Saved, but a new address of ours cannot be made yet. Try again later.',
};

const OPTIONS = [
  {
    value: 'application',
    title: 'An address from us',
    says: 'Employers see an address on our domain, made for you. We read what comes to it, sort it, and pass it on to your inbox. Nothing to set up.',
  },
  {
    value: 'forwarding',
    title: 'My own address, with a rule',
    says: 'Employers see your address with +jobs. Your mail service forwards only that mail to us, and we sort it. You add the rule yourself, on a computer. We read only what the rule sends.',
  },
  {
    value: 'plain',
    title: 'My plain address',
    says: 'Employers see your own address. We do not see their replies. You can still mark replies by hand.',
  },
] as const;

function ChoiceForm({ current }: { current: string }) {
  return (
    <form action={chooseAction}>
      <fieldset>
        <legend>Where should replies go?</legend>
        {OPTIONS.map((o) => (
          <p key={o.value}>
            <label>
              <input
                type="radio"
                name="choice"
                value={o.value}
                defaultChecked={o.value === current}
              />{' '}
              <strong>{o.title}</strong>
            </label>
            <br />
            {o.says}
          </p>
        ))}
      </fieldset>
      <button type="submit">Save</button>
    </form>
  );
}

function ForwardingForms({
  rejectionMail,
  pausedFor,
}: {
  rejectionMail: 'forward' | 'summary';
  pausedFor: 'refused' | 'complaint' | null;
}) {
  return (
    <>
      <form action={rejectionAction}>
        <label>
          Rejections:{' '}
          <select name="mode" defaultValue={rejectionMail}>
            <option value="forward">send each one</option>
            <option value="summary">one summary a week</option>
          </select>
        </label>{' '}
        <button type="submit">Save</button>
      </form>
      {pausedFor === null ? null : (
        <form action={resumeAction}>
          <p>
            We stopped sending mail on to you because{' '}
            {pausedFor === 'complaint'
              ? 'you marked one of our forwards as spam'
              : 'your mailbox refused it'}
            . What is held waits in your replies. To start again, press the button.
          </p>
          <button type="submit">Start forwarding again</button>
        </form>
      )}
    </>
  );
}

/** Where employers' replies go. Forms that need an account always use your plain address. */
export default async function ReplyAddressPage({ searchParams }: Props) {
  const q = await searchParams;
  const notice = typeof q.notice === 'string' ? NOTICES[q.notice] : undefined;
  const res = await loadReplyAddress(await serverDeps());
  if (!res.ok)
    return (
      <>
        <h1>Address for employers</h1>
        <ErrorState title="We could not load this" description="Try again in a moment." />
      </>
    );
  const a = res.value;
  if (!a.available)
    return (
      <>
        <h1>Address for employers</h1>
        <EmptyState
          title="Not open yet"
          description="Receiving employers' replies is not turned on. Your applications use your plain address."
        />
      </>
    );
  const current = a.choice ?? 'plain';
  return (
    <>
      <h1>Address for employers</h1>
      {notice === undefined ? null : <p role="status">{notice}</p>}
      <p>
        Choose where employers write back. Changing it changes new applications only; applications
        already prepared keep the address they have. Forms that make an account with your address
        always use your plain address, so their sign-in mail reaches you at once.
      </p>
      <ChoiceForm current={current} />
      {a.applicationAddress === null ? null : (
        <p>
          Your address from us: <code>{a.applicationAddress}</code>
        </p>
      )}
      <ForwardingForms rejectionMail={a.rejectionMail} pausedFor={a.forwardingPausedFor} />
      {a.forwardingAddress === null ? null : (
        <p>
          The address your rule sends to: <code>{a.forwardingAddress}</code>
        </p>
      )}
      {a.forwardingAddress === null ? null : (
        <p>
          Set it up for <a href="/settings/reply-address/gmail">Gmail</a> or{' '}
          <a href="/settings/reply-address/outlook">Outlook.com</a>.
        </p>
      )}
    </>
  );
}
