/**
 * Who is signed in, and the organisation a page is about. Membership is the API's decision on every
 * request (T-965 part 2); a page only reads the role it was told, to hide controls the API would
 * refuse anyway.
 */
import { employerMe, employerOrgsList } from '@autopilot/contracts/employer';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { employer } from './server.js';

export const currentEmployer = cache(async () => {
  const me = await employer(employerMe);
  if (!me.ok) {
    if (me.status === 401) redirect('/sign-in');
    throw new Error('employer API unavailable');
  }
  return me.value;
});

export const myOrgs = cache(async () => {
  const orgs = await employer(employerOrgsList);
  if (!orgs.ok) {
    if (orgs.status === 401) redirect('/sign-in');
    throw new Error('employer API unavailable');
  }
  return orgs.value.items;
});

/** The caller's organisation, or a 404 page whether it is missing or someone else's. */
export async function orgOf(orgId: string) {
  const org = (await myOrgs()).find((o) => o.id === orgId);
  if (org === undefined) notFound();
  return org;
}
