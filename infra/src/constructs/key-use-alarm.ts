import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

/**
 * Starting threshold for user-DEK unwraps by the privacy workers in an hour (T-510 7a). An export
 * unwraps one DEK; the keyring caches it, so normal load is well under this. Tune it from staging.
 */
export const DECRYPT_ALARM_PER_HOUR = 200;
/** Denied data-key Decrypt calls per hour from any principal before paging (probe signal). */
export const DENIED_DECRYPT_PER_HOUR = 3;
export const KEY_USE_NAMESPACE = 'Autopilot/Security';

export interface KeyUseAlarmProps {
  readonly envName: string;
  /** CloudWatch Logs copy of the account trail. */
  readonly trailLogGroup: logs.ILogGroup;
  /** The data (envelope) key that wraps every user's DEK. */
  readonly dataKey: kms.IKey;
  readonly topic: sns.ITopic;
  /** Metric and alarm name suffix (`autopilot-<env>-<name>`). */
  readonly name: string;
  readonly threshold: number;
  readonly description: string;
  /** Count only calls from this role's sessions; omit to count every principal. */
  readonly role?: iam.IRole;
  /** Count only calls from sessions of any role other than this one (any unexpected caller). */
  readonly exceptRole?: iam.IRole;
  /** Like `exceptRole`, for a key more than one role may use: counts callers outside all of them. */
  readonly exceptRoles?: readonly iam.IRole[];
  /**
   * AWS services use this key for themselves (SES writes the mail, SNS fills the queue): do not count
   * calls that carry a service as their identity. The key policy names which services may.
   */
  readonly exceptAwsServices?: boolean;
  /** KMS operations to count (default Decrypt only). */
  readonly eventNames?: readonly string[];
  /** Count only AccessDenied calls, on any key (CloudTrail may omit the resource on denials). */
  readonly deniedOnly?: boolean;
}

/**
 * Pages on kms:Decrypt (or the given operations) against a key, counted from CloudTrail (ADR-0024 detection, kept
 * after the G11 split in ADR-0026). Sums over one hour; missing data never breaches.
 */
export class KeyUseAlarm extends Construct {
  public readonly alarm: cw.Alarm;

  constructor(scope: Construct, id: string, props: KeyUseAlarmProps) {
    super(scope, id);
    const terms = [
      logs.FilterPattern.stringValue('$.eventSource', '=', 'kms.amazonaws.com'),
      logs.FilterPattern.any(
        ...(props.eventNames ?? ['Decrypt']).map((n) =>
          logs.FilterPattern.stringValue('$.eventName', '=', n),
        ),
      ),
    ];
    // CloudTrail can omit resources[] when IAM denies the call, so the denied-probe alarm counts
    // every AccessDenied Decrypt in the account rather than only those naming the data key.
    if (props.deniedOnly !== true)
      terms.push(logs.FilterPattern.stringValue('$.resources[0].ARN', '=', props.dataKey.keyArn));
    if (props.role !== undefined)
      terms.push(
        logs.FilterPattern.stringValue(
          '$.userIdentity.sessionContext.sessionIssuer.arn',
          '=',
          props.role.roleArn,
        ),
      );
    // A comparison on a missing property never matches in a CloudWatch JSON filter, so identities
    // with no session issuer (IAM users, root, federated callers) need their own branch.
    const allowed = [
      ...(props.exceptRole !== undefined ? [props.exceptRole] : []),
      ...(props.exceptRoles ?? []),
    ];
    if (allowed.length > 0)
      terms.push(
        logs.FilterPattern.any(
          logs.FilterPattern.all(
            ...allowed.map((r) =>
              logs.FilterPattern.stringValue(
                '$.userIdentity.sessionContext.sessionIssuer.arn',
                '!=',
                r.roleArn,
              ),
            ),
          ),
          props.exceptAwsServices === true
            ? logs.FilterPattern.all(
                logs.FilterPattern.stringValue('$.userIdentity.type', '!=', 'AssumedRole'),
                logs.FilterPattern.stringValue('$.userIdentity.type', '!=', 'AWSService'),
              )
            : logs.FilterPattern.stringValue('$.userIdentity.type', '!=', 'AssumedRole'),
        ),
      );
    if (props.deniedOnly === true)
      terms.push(logs.FilterPattern.stringValue('$.errorCode', '=', 'AccessDenied'));
    new logs.MetricFilter(this, 'Filter', {
      logGroup: props.trailLogGroup,
      filterPattern: logs.FilterPattern.all(...terms),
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
      threshold: props.threshold,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.alarm.addAlarmAction(new cwActions.SnsAction(props.topic));
  }
}
