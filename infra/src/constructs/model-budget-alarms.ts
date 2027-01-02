/**
 * The alarms on the day's model money: refusals for budget (T-712), a route or pot at 70% of its day
 * (T-980 D6) and the empty pot of the visitors (T-863), and on
 * employers' forms that refuse our mail domain (T-1014). Split out of slo-alarms.ts, whose file length
 * is at its budget; the alarm and metric builders are passed in, so the two files do not import each other.
 */
import type * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { OPS_ALARMS } from '@autopilot/observability/alert-rules';

type MakeAlarm = (
  id: string,
  metric: cw.IMetric,
  p: { threshold: number; description: string },
) => unknown;
type EmfMetric = (
  name: string,
  p: { dims?: Record<string, string>; minutes?: number },
) => cw.IMetric;

export function modelBudgetAlarms(alarm: MakeAlarm, emfMetric: EmfMetric): void {
  alarm(
    'llm-refusals-high',
    emfMetric('llm.calls', {
      dims: { outcome: 'budget_refused' },
      minutes: OPS_ALARMS.llmBudgetRefusalsMinutes,
    }),
    {
      threshold: OPS_ALARMS.llmBudgetRefusals,
      description: `${String(OPS_ALARMS.llmBudgetRefusals)} or more model calls refused for budget in an hour: users are hitting their caps`,
    },
  );
  // T-980 D6: one alarm for every route and pot (the log line names which); it sums both scopes.
  alarm(
    'llm-budget-near-limit',
    emfMetric('llm.budget.near_limit', { minutes: OPS_ALARMS.llmBudgetNearLimitMinutes }),
    {
      threshold: OPS_ALARMS.llmBudgetNearLimit,
      description: `A model route or pot passed 70% of its daily limit: raise the limit or find the cause before people are refused (runbook slo.md)`,
    },
  );
  alarm(
    'start-guest-pot-empty',
    emfMetric('start.model_refused', {
      dims: { outcome: 'pot' },
      minutes: OPS_ALARMS.guestPotMinutes,
    }),
    {
      threshold: 1,
      description:
        'The daily model budget for visitors without an account is spent: the start chat answers by rules only until midnight UTC',
    },
  );
  // T-1014: our mail domain may be on a list of refused domains; people then lose their reply address.
  alarm(
    'mail-domain-refused',
    emfMetric('mail.address_refused', {
      dims: { outcome: 'application' },
      minutes: OPS_ALARMS.mailDomainRefusedMinutes,
    }),
    {
      threshold: OPS_ALARMS.mailDomainRefused,
      description: `${String(OPS_ALARMS.mailDomainRefused)} employers in a day refuse our mail domain on their form for the first time (runbook inbound-mail.md)`,
    },
  );
}
