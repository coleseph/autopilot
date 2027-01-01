import { Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { ShowCodeForm } from '../../../../../components/show-code-form.js';
import { loadMailSetup, loadReplyAddress } from '../../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { showCodeAction, startAction, testAction } from './actions.js';

export const metadata: Metadata = { title: 'Set up Gmail' };
export const dynamic = 'force-dynamic';

/**
 * A guided page for Gmail (T-1017, docs/design/T-1013.md sections 4.2 and 8). Gmail asks to confirm a
 * forwarding address by sending a code to it. We show that code once, here, to the person who started the
 * set-up; the person enters it in Gmail. We never enter it, open its link, or keep it.
 */
export default async function GmailSetupPage() {
  const deps = await serverDeps();
  const [address, setup] = await Promise.all([loadReplyAddress(deps), loadMailSetup(deps)]);
  if (!address.ok || !setup.ok)
    return (
      <>
        <h1>Set up Gmail</h1>
        <ErrorState title="We could not load this" description="Try again in a moment." />
      </>
    );
  const { forwardingAddress } = address.value;
  if (!address.value.available || forwardingAddress === null)
    return (
      <>
        <h1>Set up Gmail</h1>
        <EmptyState
          title="Choose “My own address” first"
          description="Pick it on the Address for employers page. We then make the address Gmail forwards to."
        />
      </>
    );
  const s = setup.value;
  return (
    <>
      <h1>Set up Gmail</h1>
      <p>
        Do this on a computer. It takes about five minutes. The set-up stays open for 30 minutes.
      </p>
      {s.open ? null : (
        <form action={startAction}>
          <Button type="submit">Start set-up</Button>
        </form>
      )}
      {s.open ? (
        <>
          <ol>
            <li>
              In Gmail, open <strong>Settings</strong> → <strong>See all settings</strong> →{' '}
              <strong>Forwarding and POP/IMAP</strong> → <strong>Add a forwarding address</strong>.
            </li>
            <li>
              Enter <code>{forwardingAddress}</code>. Gmail sends a confirmation code to it.
            </li>
            <li>
              {s.codeReady
                ? 'The code has come. Press the button and type it into Gmail yourself.'
                : s.shown
                  ? 'The code was shown. If you need another, start the set-up again.'
                  : 'Wait for the code. This page does not update by itself: reload it in a minute.'}
              {s.codeReady ? <ShowCodeForm execute={showCodeAction} /> : null}
            </li>
            <li>
              Import <a href="/settings/reply-address/filters">the filter file</a> in Gmail:{' '}
              <strong>Filters and Blocked Addresses</strong> → <strong>Import filters</strong>. It
              forwards only mail to your +jobs address.
            </li>
            <li>
              Press “Send a test”. We send one message to your +jobs address; when it comes back
              through your rule, this page says it works.
              <form action={testAction}>
                <Button type="submit">Send a test</Button>
              </form>
              <p role="status">{testWords(s.test)}</p>
            </li>
          </ol>
          <p>
            <strong>Do not forward all your mail.</strong> The filter names your +jobs address.
          </p>
        </>
      ) : null}
    </>
  );
}

function testWords(test: 'none' | 'sent' | 'works' | 'missing'): string {
  if (test === 'works') return 'Works: the test message came back through your rule.';
  if (test === 'sent') return 'The test is on its way. Reload this page in a minute.';
  if (test === 'missing')
    return 'The test did not come back in 10 minutes. Check that Gmail confirmed the forwarding address (step 2) and that the imported filter is on, then send another test.';
  return '';
}
