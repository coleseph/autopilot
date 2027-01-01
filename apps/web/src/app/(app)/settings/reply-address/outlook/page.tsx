import { EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadReplyAddress } from '../../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Set up Outlook.com' };
export const dynamic = 'force-dynamic';

/**
 * A guided page for Outlook.com (T-1017, docs/design/T-1013.md section 4.3): one rule that sends only
 * +jobs mail on to the address of ours. Outlook.com asks for no confirmation, as far as we know.
 */
export default async function OutlookSetupPage() {
  const res = await loadReplyAddress(await serverDeps());
  if (!res.ok)
    return (
      <>
        <h1>Set up Outlook.com</h1>
        <ErrorState title="We could not load this" description="Try again in a moment." />
      </>
    );
  const { forwardingAddress, jobsAddress } = res.value;
  if (!res.value.available || forwardingAddress === null || jobsAddress === null)
    return (
      <>
        <h1>Set up Outlook.com</h1>
        <EmptyState
          title="Choose “My own address” first"
          description="Pick it on the Address for employers page. We then make the address your rule sends to."
        />
      </>
    );
  return (
    <>
      <h1>Set up Outlook.com</h1>
      <p>Do this on a computer. It takes about five minutes.</p>
      <p role="note">
        Work and school Microsoft accounts often block forwarding to another organization. If yours
        does, use an address from us instead, or mark replies by hand.
      </p>
      <ol>
        <li>
          Open Outlook.com, then <strong>Settings</strong> → <strong>Mail</strong> →{' '}
          <strong>Rules</strong> → <strong>Add new rule</strong>.
        </li>
        <li>
          Condition: <strong>Recipient address includes</strong> <code>{jobsAddress}</code>. Only
          that address.
        </li>
        <li>
          Action: <strong>Forward to</strong> <code>{forwardingAddress}</code>. Keep a copy in your
          inbox.
        </li>
        <li>Save the rule.</li>
      </ol>
      <p>
        <strong>Do not forward all your mail.</strong> The rule must name <code>{jobsAddress}</code>
        . Mail that is not for job applications would otherwise reach us, and we delete what we
        cannot sort.
      </p>
    </>
  );
}
