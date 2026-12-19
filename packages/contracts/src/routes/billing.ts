import { z } from 'zod';
import { defineContract } from '../route';

/**
 * Billing (T-508, docs/design/T-508.md section 7). The plan and its limits are read from the
 * worker-written entitlements row; no request body anywhere carries a plan or a limit.
 */
export const BILLING_PLAN_KEYS = ['free', 'pro'] as const;
export const PlanKeySchema = z.enum(BILLING_PLAN_KEYS);
export type PlanKeyValue = z.infer<typeof PlanKeySchema>;

export const BillingView = z.object({
  plan: PlanKeySchema,
  catalogVersion: z.int().min(1),
  entitlements: z.object({
    dailyCap: z.int().min(0),
    weeklyCap: z.int().min(0),
    voiceMinutesMonth: z.int().min(0),
    agentDraftsWeek: z.int().min(0),
  }),
  /** The subscription granting a paid plan; null on free. */
  subscription: z
    .object({
      status: z.string().max(40),
      periodEnd: z.iso.datetime().nullable(),
      cancelAtPeriodEnd: z.boolean(),
    })
    .nullable(),
});
export type BillingView = z.infer<typeof BillingView>;

export const billingGet = defineContract({
  id: 'billing.get',
  method: 'GET',
  path: '/v1/billing',
  response: BillingView,
  auth: { kind: 'authenticated', audiences: ['web'] },
});
