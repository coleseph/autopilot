import { Page, PageHeader } from '@autopilot/ui';
import { ResultForm } from '../../../components/result-form.js';
import { currentEmployer } from '../../../lib/session.js';
import { acceptInvitationAction } from '../../actions.js';

export const metadata = { title: 'Join an organisation' };

/**
 * Accept an invitation by pasting its code. The code is never in a URL, so it cannot leak through
 * history, logs or a Referer. The API accepts it only for the email it was sent to (D8).
 */
export default async function AcceptPage() {
  const me = await currentEmployer();
  return (
    <Page>
      <PageHeader
        title="Join an organisation"
        description={`Paste the invitation code you were given. It works only for ${me.email}.`}
        back={{ href: '/', label: 'Your organisations' }}
      />
      <ResultForm action={acceptInvitationAction} submitLabel="Join">
        <label>
          Invitation code
          <input name="token" required maxLength={43} autoComplete="off" spellCheck={false} />
        </label>
      </ResultForm>
    </Page>
  );
}
