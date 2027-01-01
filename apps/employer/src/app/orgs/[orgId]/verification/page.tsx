import {
  CLAIM_METHODS,
  employerClaimsList,
  type EmployerClaim,
} from '@autopilot/contracts/employer';
import { Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../../../../components/header.js';
import { OrgTabs } from '../../../../components/org-tabs.js';
import { ResultForm } from '../../../../components/result-form.js';
import {
  CLAIM_FLAG_TEXT,
  CLAIM_STATUS_TEXT,
  claimRefusalText,
  VERIFICATION_LABEL,
} from '../../../../lib/copy.js';
import { idParam, refusedNotice } from '../../../../lib/params.js';
import { employer } from '../../../../lib/server.js';
import { currentEmployer, orgOf } from '../../../../lib/session.js';
import { checkClaimAction, createClaimAction, withdrawClaimAction } from '../../../actions.js';

export const metadata = { title: 'Verify your company' };

type ListResult = Awaited<ReturnType<typeof employer<typeof employerClaimsList>>>;

const METHOD_LABEL = { dns: 'A DNS record', file: 'A file on your website' } as const;

function ClaimRow({ orgId, claim }: { orgId: string; claim: EmployerClaim }) {
  const open = ['pending', 'review', 'disputed'].includes(claim.status);
  return (
    <div className="ap-stack">
      <strong>{claim.domain}</strong>
      <span>{METHOD_LABEL[claim.method]}</span>
      <p>{CLAIM_STATUS_TEXT[claim.status]}</p>
      {claim.flags.map((f) => (
        <p key={f}>{CLAIM_FLAG_TEXT[f]}</p>
      ))}
      {open ? <span>Expires {new Date(claim.expiresAt).toUTCString()}</span> : null}
      <div className="ap-cluster">
        {open ? (
          <form action={checkClaimAction}>
            <input type="hidden" name="orgId" value={orgId} />
            <input type="hidden" name="claimId" value={claim.id} />
            <button type="submit">Check again</button>
          </form>
        ) : null}
        {claim.status === 'verified' ? null : (
          <form action={withdrawClaimAction}>
            <input type="hidden" name="orgId" value={orgId} />
            <input type="hidden" name="claimId" value={claim.id} />
            <button type="submit">Withdraw</button>
          </form>
        )}
      </div>
    </div>
  );
}

function ClaimList({ orgId, list }: { orgId: string; list: ListResult }) {
  if (!list.ok) return <p role="alert">Your claims could not be loaded. Try again in a moment.</p>;
  if (list.value.items.length === 0) return <p>No claims yet.</p>;
  return list.value.items.map((c) => <ClaimRow key={c.id} orgId={orgId} claim={c} />);
}

function NewClaimForm({ orgId }: { orgId: string }) {
  return (
    <>
      <p>
        Prove the company owns its web address by publishing a short code. We never ask for a
        password, and we only read the one record or file.
      </p>
      <ResultForm
        action={createClaimAction}
        submitLabel="Get my code"
        tokenLabel="Publish this exactly"
      >
        <input type="hidden" name="orgId" value={orgId} />
        <label>
          Company web address
          <input name="domain" required maxLength={253} autoComplete="off" placeholder="acme.com" />
        </label>
        <label>
          How you will publish it
          <select name="method" defaultValue="dns">
            {CLAIM_METHODS.map((m) => (
              <option key={m} value={m}>
                {METHOD_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
      </ResultForm>
    </>
  );
}

/** Verify your company: claim a domain, publish the record once, watch the result. Owners only. */
export default async function VerificationPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const orgId = idParam((await params).orgId);
  const me = await currentEmployer();
  const org = await orgOf(orgId);
  const notice = refusedNotice((await searchParams)?.refused, claimRefusalText);
  const list =
    org.role === 'owner' ? await employer(employerClaimsList, { params: { orgId } }) : null;
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={org.name} back={{ href: '/', label: 'Your organisations' }} />
      <OrgTabs orgId={orgId} current="verification" />
      <p>{VERIFICATION_LABEL[org.verificationStatus]}</p>
      {notice === undefined ? null : <p role="alert">{notice}</p>}
      {list === null ? (
        <p>Only an owner can verify this organisation.</p>
      ) : (
        <Stack>
          <NewClaimForm orgId={orgId} />
          <ClaimList orgId={orgId} list={list} />
        </Stack>
      )}
    </Page>
  );
}
