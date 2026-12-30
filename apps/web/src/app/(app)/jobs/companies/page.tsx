import {
  COMPANY_PAGE_FAILURE_TEXT,
  COMPANY_PAGE_REASON_TEXT,
  companyPageStatus,
} from '@autopilot/app-client/company-pages';
import { Button, EmptyState, ErrorState, PageHeader, Stack } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadCompanyPages, type CompanyPageRequest } from '../../../../lib/company-pages-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { addCompanyPageAction } from './actions.js';

export const metadata: Metadata = { title: 'Add a company' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function failureText(reason: string | undefined): string {
  return reason !== undefined && Object.hasOwn(COMPANY_PAGE_FAILURE_TEXT, reason)
    ? ((COMPANY_PAGE_FAILURE_TEXT as Readonly<Record<string, string>>)[reason] ?? '')
    : 'This is not available right now. Try again in a minute.';
}

function reasonText(reason: string | undefined): string {
  return reason !== undefined && Object.hasOwn(COMPANY_PAGE_REASON_TEXT, reason)
    ? ((COMPANY_PAGE_REASON_TEXT as Readonly<Record<string, string>>)[reason] ?? '')
    : '';
}

interface NoticeProps {
  readonly error: string | undefined;
  readonly notice: string | undefined;
  readonly reason: string | undefined;
}

function Notice({ error, notice, reason }: NoticeProps) {
  if (error !== undefined) return <p role="alert">{failureText(error)}</p>;
  if (notice === 'added') {
    return <p role="status">Thanks. We are checking the page and will show the answer below.</p>;
  }
  if (notice === 'refused') {
    return <p role="status">{`That page was not added. ${reasonText(reason)}`.trim()}</p>;
  }
  return null;
}

function Requests({ requests }: { requests: readonly CompanyPageRequest[] }) {
  if (requests.length === 0) {
    return <EmptyState title="No companies added yet" description="Pages you add show up here." />;
  }
  return (
    <ul>
      {requests.map((r) => (
        <li key={r.id}>
          <strong>{r.company}</strong>: {companyPageStatus(r)}
        </li>
      ))}
    </ul>
  );
}

export default async function CompaniesPage({ searchParams }: Props) {
  const params = await searchParams;
  const res = await loadCompanyPages(await serverDeps());
  return (
    <Stack gap="4">
      <PageHeader
        title="Add a company"
        description="Paste a company's careers page and we will follow its open jobs. We read only public pages, never LinkedIn, Indeed or Glassdoor."
      />
      <Notice
        error={one(params['error'])}
        notice={one(params['notice'])}
        reason={one(params['reason'])}
      />
      <form action={addCompanyPageAction}>
        <p>
          <label htmlFor="company">Company name</label>
          <input id="company" name="company" required maxLength={200} autoComplete="off" />
        </p>
        <p>
          <label htmlFor="url">Careers page address</label>
          <input
            id="url"
            name="url"
            type="url"
            required
            maxLength={2000}
            placeholder="https://example.com/careers"
            autoComplete="off"
          />
        </p>
        <Button type="submit">Add this company</Button>
      </form>
      <section aria-labelledby="added-companies">
        <h2 id="added-companies">Companies you added</h2>
        {res.ok ? (
          <Requests requests={res.value} />
        ) : (
          <ErrorState title="Could not load your companies" description={failureText(res.reason)} />
        )}
      </section>
      <p>
        <Link href="/jobs">Back to jobs</Link>
      </p>
    </Stack>
  );
}
