import {
  PERMISSION_TEXTS,
  type RouteContract,
  employerCompaniesList,
  employerJobsClaimable,
  employerLinksList,
  employerPermissionsList,
  DELIVERY_CHOICES,
} from '@autopilot/contracts/employer';
import { Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../../../../components/header.js';
import { OrgTabs } from '../../../../components/org-tabs.js';
import { ResultForm } from '../../../../components/result-form.js';
import { DELIVERY_LABEL, LINK_STATUS_TEXT, linkedJobsRefusalText } from '../../../../lib/copy.js';
import { idParam, refusedNotice } from '../../../../lib/params.js';
import { employer } from '../../../../lib/server.js';
import { currentEmployer, orgOf } from '../../../../lib/session.js';
import {
  chooseDeliveryAction,
  claimJobsAction,
  createLinkAction,
  grantPermissionAction,
  withdrawPermissionAction,
} from '../../../linked-actions.js';

export const metadata = { title: 'Linked jobs' };

type Answer<C extends RouteContract> = Awaited<ReturnType<typeof employer<C>>>;

function Links({ list }: { list: Answer<typeof employerLinksList> }) {
  if (!list.ok) return <p role="alert">Links could not be loaded. Try again in a moment.</p>;
  if (list.value.items.length === 0) return <p>No links yet.</p>;
  return list.value.items.map((l) => (
    <div key={l.id} className="ap-cluster">
      <span>{l.url}</span>
      <span>{LINK_STATUS_TEXT[l.status]}</span>
      {l.jobCount === null ? null : <span>{l.jobCount} jobs</span>}
    </div>
  ));
}

function PermissionForm({
  orgId,
  company,
}: {
  orgId: string;
  company: { companyId: string; name: string };
}) {
  return (
    <form action={grantPermissionAction} className="ap-stack">
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="companyId" value={company.companyId} />
      <p>{PERMISSION_TEXTS.v1}</p>
      <label>
        <input type="checkbox" name="showsDescription" />{' '}
        {PERMISSION_TEXTS['v1-description'].slice(PERMISSION_TEXTS.v1.length + 1)}
      </label>
      <button type="submit">Give permission for {company.name}</button>
    </form>
  );
}

function Permissions({
  orgId,
  owner,
  companies,
  perms,
}: {
  orgId: string;
  owner: boolean;
  companies: Answer<typeof employerCompaniesList>;
  perms: Answer<typeof employerPermissionsList>;
}) {
  if (!companies.ok || !perms.ok)
    return <p role="alert">Permissions could not be loaded. Try again in a moment.</p>;
  const active = perms.value.items.filter((p) => p.withdrawnAt === null);
  const given = new Set(active.map((p) => p.companyId));
  const names = new Map(companies.value.items.map((c) => [c.companyId, c.name]));
  return (
    <Stack>
      {active.map((p) => (
        <div key={p.id} className="ap-cluster">
          <span>{names.get(p.companyId) ?? 'Your company'}</span>
          <span>{p.claimedJobs} jobs claimed</span>
          <a href={`/orgs/${orgId}/linked-jobs?permission=${p.id}`}>Pick jobs</a>
          {owner ? (
            <form action={withdrawPermissionAction}>
              <input type="hidden" name="orgId" value={orgId} />
              <input type="hidden" name="permissionId" value={p.id} />
              <button type="submit">Take permission back</button>
            </form>
          ) : null}
        </div>
      ))}
      {owner
        ? companies.value.items
            .filter((c) => !given.has(c.companyId))
            .map((c) => <PermissionForm key={c.companyId} orgId={orgId} company={c} />)
        : null}
      {active.length === 0 && !owner ? <p>An owner must give permission first.</p> : null}
    </Stack>
  );
}

function Pick({
  orgId,
  permissionId,
  res,
}: {
  orgId: string;
  permissionId: string;
  res: Answer<typeof employerJobsClaimable>;
}) {
  if (!res.ok) return <p role="alert">{linkedJobsRefusalText(res.status)}</p>;
  if (res.value.items.length === 0) return <p>No jobs are ready to claim.</p>;
  return (
    <form action={claimJobsAction} className="ap-stack">
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="permissionId" value={permissionId} />
      {res.value.items.map((j) => (
        <label key={j.jobId}>
          <input type="checkbox" name="jobId" value={j.jobId} /> {j.title}
        </label>
      ))}
      <button type="submit">Claim the jobs I ticked</button>
    </form>
  );
}

function Delivery({ orgId }: { orgId: string }) {
  return (
    <form action={chooseDeliveryAction} className="ap-stack">
      <input type="hidden" name="orgId" value={orgId} />
      <fieldset>
        <legend>Where should applications to your claimed jobs go?</legend>
        {DELIVERY_CHOICES.map((c) => (
          <label key={c}>
            <input type="radio" name="choice" value={c} required /> {DELIVERY_LABEL[c]}
          </label>
        ))}
      </fieldset>
      <p>Until you answer, nothing changes: people can still apply the way they do now.</p>
      <button type="submit">Save answer</button>
    </form>
  );
}

/** Linked jobs (T-967 D4 to D10): paste a link, give permission, pick jobs, say where applications go. */
export default async function LinkedJobsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const orgId = idParam((await params).orgId);
  const me = await currentEmployer();
  const org = await orgOf(orgId);
  const sp = await searchParams;
  const notice = refusedNotice(sp?.refused, linkedJobsRefusalText);
  const permission = typeof sp?.permission === 'string' ? idParam(sp.permission) : null;
  const owner = org.role === 'owner';
  const recruiting = owner || org.role === 'recruiter';
  const [links, companies, perms, claimable] = await Promise.all([
    employer(employerLinksList, { params: { orgId } }),
    employer(employerCompaniesList, { params: { orgId } }),
    employer(employerPermissionsList, { params: { orgId } }),
    permission !== null && recruiting
      ? employer(employerJobsClaimable, { params: { orgId, permissionId: permission } })
      : Promise.resolve(null),
  ]);
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={org.name} back={{ href: '/', label: 'Your organisations' }} />
      <OrgTabs orgId={orgId} current="linked-jobs" />
      {notice === undefined ? null : <p role="alert">{notice}</p>}
      <Stack>
        <h2>Your careers page</h2>
        {recruiting ? (
          <ResultForm action={createLinkAction} submitLabel="Read this page">
            <input type="hidden" name="orgId" value={orgId} />
            <label>
              Web address of your careers page
              <input name="url" type="url" required maxLength={2048} autoComplete="off" />
            </label>
          </ResultForm>
        ) : null}
        <Links list={links} />
        <h2>Permission</h2>
        <Permissions orgId={orgId} owner={owner} companies={companies} perms={perms} />
        {permission !== null && claimable !== null ? (
          <Pick orgId={orgId} permissionId={permission} res={claimable} />
        ) : null}
        {recruiting ? <Delivery orgId={orgId} /> : null}
      </Stack>
    </Page>
  );
}
