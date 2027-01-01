import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { KEY_USE_NAMESPACE } from './key-use-alarm.js';

interface SecretReadAlarmProps {
  readonly envName: string;
  readonly trailLogGroup: logs.ILogGroup;
  /** The secret's name (`autopilot/<env>/notify-apns`); matched as a substring of whatever id the caller sent. */
  readonly secretName: string;
  /** The only role expected to read it (the workers task role). */
  readonly allowedRole: iam.IRole;
  /** Other roles that may read it, when more than one does (the job mail address key, T-1017). */
  readonly alsoAllowed?: readonly iam.IRole[];
  readonly topic: sns.ITopic;
  readonly name: string;
  readonly description: string;
}

/**
 * Pages when anything other than the expected role calls `GetSecretValue` on one secret (T-934: the
 * APNs key). Counted from CloudTrail, like the key-use alarms; callers without a role session
 * (users, root) count too. Missing data never breaches.
 */
export class SecretReadAlarm extends Construct {
  public readonly alarm: cw.Alarm;

  constructor(scope: Construct, id: string, props: SecretReadAlarmProps) {
    super(scope, id);
    const SECRET_ID_PATTERN = `*${props.secretName}*`;
    new logs.MetricFilter(this, 'Filter', {
      logGroup: props.trailLogGroup,
      filterPattern: logs.FilterPattern.all(
        logs.FilterPattern.stringValue('$.eventSource', '=', 'secretsmanager.amazonaws.com'),
        logs.FilterPattern.stringValue('$.eventName', '=', 'GetSecretValue'),
        // CloudTrail records the id as sent: the name, a partial ARN (no random suffix) or the full ARN.
        // A wildcard on the secret's name covers all three.
        logs.FilterPattern.stringValue('$.requestParameters.secretId', '=', SECRET_ID_PATTERN),
        logs.FilterPattern.any(
          logs.FilterPattern.all(
            ...[props.allowedRole, ...(props.alsoAllowed ?? [])].map((r) =>
              logs.FilterPattern.stringValue(
                '$.userIdentity.sessionContext.sessionIssuer.arn',
                '!=',
                r.roleArn,
              ),
            ),
          ),
          logs.FilterPattern.stringValue('$.userIdentity.type', '!=', 'AssumedRole'),
        ),
      ),
      metricNamespace: KEY_USE_NAMESPACE,
      metricName: props.name,
      metricValue: '1',
    });
    this.alarm = new cw.Alarm(this, 'Alarm', {
      alarmName: `autopilot-${props.envName}-${props.name}`,
      alarmDescription: props.description,
      metric: new cw.Metric({
        namespace: KEY_USE_NAMESPACE,
        metricName: props.name,
        statistic: 'Sum',
        period: Duration.hours(1),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.alarm.addAlarmAction(new cwActions.SnsAction(props.topic));
  }
}
