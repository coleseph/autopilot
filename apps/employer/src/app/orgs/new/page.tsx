import { Page, PageHeader } from '@autopilot/ui';
import { ResultForm } from '../../../components/result-form.js';
import { currentEmployer } from '../../../lib/session.js';
import { createOrgAction } from '../../actions.js';

export const metadata = { title: 'Create an organisation' };

export default async function NewOrgPage() {
  await currentEmployer();
  return (
    <Page>
      <PageHeader
        title="Create an organisation"
        description="You will be its owner. It stays unverified until it is checked, and until then it cannot reach candidates."
        back={{ href: '/', label: 'Your organisations' }}
      />
      <ResultForm action={createOrgAction} submitLabel="Create">
        <label>
          Organisation name
          <input name="name" required maxLength={200} autoComplete="organization" />
        </label>
      </ResultForm>
    </Page>
  );
}
