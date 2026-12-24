import { z } from 'zod';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, withMobile } from '../route';
import { SupportActivityItem, SupportDuration, SupportGrant, SupportScope } from '../support';

/** User-side support access routes (docs/design/T-512.md section 3.2). Staff routes live in apps/admin. */
const GrantParams = strict({ grantId: Id });

export const supportGrantsCreate = defineContract({
  id: 'support.grants_create',
  method: 'POST',
  path: '/v1/support/grants',
  body: strict({
    scopes: z.array(SupportScope).min(1).max(5),
    duration: SupportDuration,
    ticketRef: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,64}$/)
      .optional(),
  }),
  response: SupportGrant,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
  stepUp: true,
});

export const supportGrantsList = defineContract({
  id: 'support.grants_list',
  method: 'GET',
  path: '/v1/support/grants',
  query: PageQuery,
  response: Page(SupportGrant),
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});

export const supportGrantsRevoke = defineContract({
  id: 'support.grants_revoke',
  method: 'DELETE',
  path: '/v1/support/grants/:grantId',
  params: GrantParams,
  response: SupportGrant,
  auth: withMobile({
    kind: 'owner',
    audiences: ['web'],
    resource: 'support_grant',
    idParam: 'grantId',
  }),
});

export const supportActivity = defineContract({
  id: 'support.activity',
  method: 'GET',
  path: '/v1/support/activity',
  query: strict({
    before: z.iso.datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
  response: z.object({
    items: z.array(SupportActivityItem),
    nextBefore: z.iso.datetime().nullable(),
  }),
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});
