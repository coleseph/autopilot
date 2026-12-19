import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

/**
 * Starting threshold for user-DEK unwraps by one role in an hour (T-510 7a). An export unwraps one
 * DEK; the keyring caches it, so normal load is well under this. Tune it from staging.
 */
export const DECRYPT_ALARM_PER_HOUR = 200;
export const DEK_UNWRAP_METRIC = {
  namespace: 'Autopilot/Security',
  name: 'PrivacyWorkersDekUnwrap',
} as const;

export interface KeyUseAlarmProps {
  readonly envName: string;
  /** CloudWatch Logs copy of the account trail. */
  readonly trailLogGroup: logs.ILogGroup;
  /** The data (envelope) key that wraps every user's DEK. */
  readonly dataKey: kms.IKey;
  /** The role whose kms:Decrypt calls are counted: PrivacyWorkers, the only worker role with the grant (ADR-0026). */
  readonly role: iam.IRole;
  readonly topic: sns.ITopic;
}

/**
 * Pages when a role unwraps unusually many user DEKs (ADR-0024 detection, kept after the G11 split).
 * Counts CloudTrail kms:Decrypt events on the data key issued by the role's sessions.
 */
export class KeyUseAlarm extends Construct {
  public readonly alarm: cw.Alarm;

  constructor(scope: Construct, id: string, props: KeyUseAlarmProps) {
    super(scope, id);
    new logs.MetricFilter(this, 'Filter', {
      logGroup: props.trailLogGroup,
      filterPattern: logs.FilterPattern.all(
        logs.FilterPattern.stringValue('$.eventSource', '=', 'kms.amazonaws.com'),
        logs.FilterPattern.stringValue('$.eventName', '=', 'Decrypt'),
        logs.FilterPattern.stringValue(
          '$.userIdentity.sessionContext.sessionIssuer.arn',
          '=',
          props.role.roleArn,
        ),
        logs.FilterPattern.stringValue('$.resources[0].ARN', '=', props.dataKey.keyArn),
      ),
      metricNamespace: DEK_UNWRAP_METRIC.namespace,
      metricName: DEK_UNWRAP_METRIC.name,
      metricValue: '1',
    });
    this.alarm = new cw.Alarm(this, 'Alarm', {
      alarmName: `autopilot-${props.envName}-${DEK_UNWRAP_METRIC.name}`,
      alarmDescription:
        'Privacy workers unwrapped more user DEKs in an hour than the baseline (ADR-0024, T-510 7a). ' +
        'Check running exports and deletions; if unexplained, follow the data key exposure playbook.',
      metric: new cw.Metric({
        namespace: DEK_UNWRAP_METRIC.namespace,
        metricName: DEK_UNWRAP_METRIC.name,
        statistic: 'Sum',
        period: Duration.hours(1),
      }),
      threshold: DECRYPT_ALARM_PER_HOUR,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.alarm.addAlarmAction(new cwActions.SnsAction(props.topic));
  }
}
