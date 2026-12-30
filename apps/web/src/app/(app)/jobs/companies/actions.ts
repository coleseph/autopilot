'use server';

import { COMPANY_PAGE_URL_MAX } from '@autopilot/contracts';
import { redirect } from 'next/navigation';
import { addCompanyPage } from '../../../../lib/company-pages-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

const PAGE = '/jobs/companies';

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/**
 * Asks to add a company's careers page. The API records the request and a worker checks the page,
 * so the answer ("checking", then added or why not) shows in the list on this page.
 */
export async function addCompanyPageAction(form: FormData): Promise<void> {
  await requireSession();
  const company = text(form, 'company');
  const url = text(form, 'url');
  if (company === '' || company.length > 200 || url === '' || url.length > COMPANY_PAGE_URL_MAX) {
    redirect(`${PAGE}?error=invalid`);
  }
  const res = await addCompanyPage(await serverDeps(), { company, url });
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  if (res.value.state !== 'rejected') redirect(`${PAGE}?notice=added`);
  // A refused address is not stored, so the list cannot say why: the page does, from the closed code.
  redirect(`${PAGE}?notice=refused&reason=${res.value.reason ?? ''}`);
}
