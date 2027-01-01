import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import type { JobMailCopies } from './job-mail-copies.js';
import type { JobMailStore } from './job-mail-store.js';
import { KEY_USE_NAMESPACE } from './key-use-alarm.js';

interface JobMailChangeAlarmProps {
  readonly envName: string;
  /** CloudWatch Logs copy of the account trail. */
  readonly trailLogGroup: logs.ILogGroup;
  readonly store: JobMailStore;
  readonly copies: JobMailCopies;
  readonly hostedZoneId: string;
  /** The topic of the forwarder's events (T-1016): who subscribes to it sees the headers of mail. */
  readonly forwardTopicArn?: string;
}

interface Watched {
  readonly source: string;
  readonly events: readonly string[];
  /** The request fields that name our resource, any of which counts; none means the whole account. */
  readonly names?: readonly (readonly [field: string, value: string])[];
}

/**
 * Pages when somebody changes where employers' mail goes (Security, on #995): the rules that receive
 * it, who hears of it, who may open or delete the bucket, and the records of the zone, the MX above
 * all. Any of them can send the mail elsewhere or end it without another sign. A deploy of this stack
 * by hand pages too, and that is meant: nobody is spared, so nobody can hide as the one who is.
 */
export class JobMailChangeAlarm extends Construct {
  constructor(scope: Construct, id: string, props: JobMailChangeAlarmProps) {
    super(scope, id);
    const { store, envName } = props;
    const metricName = 'JobMailPathChanged';
    for (const [name, w] of Object.entries(this.watched(props)))
      // One filter each: a filter pattern may hold 1,024 characters.
      new logs.MetricFilter(this, name, {
        logGroup: props.trailLogGroup,
        filterPattern: logs.FilterPattern.all(
          logs.FilterPattern.stringValue('$.eventSource', '=', w.source),
          logs.FilterPattern.any(
            ...w.events.map((e) => logs.FilterPattern.stringValue('$.eventName', '=', e)),
          ),
          ...(w.names === undefined
            ? []
            : [
                logs.FilterPattern.any(
                  ...w.names.map(([field, value]) =>
                    logs.FilterPattern.stringValue(`$.requestParameters.${field}`, '=', value),
                  ),
                ),
              ]),
        ),
        metricNamespace: KEY_USE_NAMESPACE,
        metricName,
        metricValue: '1',
      });
    store.page('PathChanged', {
      alarmName: `autopilot-${envName}-job-mail-path-changed`,
      alarmDescription:
        "Page: somebody changed where employers' mail goes (receipt rules, topic, bucket or DNS). See docs/runbooks/inbound-mail.md.",
      metric: new cw.Metric({
        namespace: KEY_USE_NAMESPACE,
        metricName,
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      threshold: 0,
      evaluationPeriods: 1,
    });
  }

  private watched({
    store,
    copies,
    hostedZoneId,
    forwardTopicArn,
  }: JobMailChangeAlarmProps): Record<string, Watched> {
    const { topicArn } = store.topic;
    return {
      // Only this stack receives mail in the account, so every rule is ours or should not be there.
      Rules: {
        source: 'ses.amazonaws.com',
        events: [
          'SetActiveReceiptRuleSet',
          'CreateReceiptRuleSet',
          'CloneReceiptRuleSet',
          'DeleteReceiptRuleSet',
          'ReorderReceiptRuleSet',
          'CreateReceiptRule',
          'UpdateReceiptRule',
          'DeleteReceiptRule',
          'SetReceiptRulePosition',
          'CreateReceiptFilter',
        ],
      },
      Topic: {
        source: 'sns.amazonaws.com',
        events: [
          'Subscribe',
          'Unsubscribe',
          'SetTopicAttributes',
          'SetSubscriptionAttributes',
          'AddPermission',
          'DeleteTopic',
        ],
        names: [
          ['topicArn', topicArn],
          ['subscriptionArn', `${topicArn}:*`],
        ],
      },
      ...(forwardTopicArn === undefined
        ? {}
        : {
            ForwardTopic: {
              source: 'sns.amazonaws.com',
              events: [
                'Subscribe',
                'Unsubscribe',
                'SetTopicAttributes',
                'SetSubscriptionAttributes',
                'AddPermission',
                'RemovePermission',
                'DeleteTopic',
              ],
              names: [
                ['topicArn', forwardTopicArn],
                ['subscriptionArn', `${forwardTopicArn}:*`],
              ],
            },
          }),
      Bucket: {
        source: 's3.amazonaws.com',
        events: [
          'PutBucketPolicy',
          'DeleteBucketPolicy',
          'PutBucketAcl',
          'PutBucketPublicAccessBlock',
          'DeleteBucketPublicAccessBlock',
          'PutBucketReplication',
          'PutBucketNotification',
          'PutBucketLifecycle',
          'DeleteBucketLifecycle',
          'PutBucketEncryption',
          'DeleteBucket',
        ],
        names: [
          ['bucketName', store.bucket.bucketName],
          ['bucketName', copies.bucket.bucketName],
        ],
      },
      // The API takes the id with and without its path.
      Zone: {
        source: 'route53.amazonaws.com',
        events: ['ChangeResourceRecordSets', 'DeleteHostedZone', 'DisableHostedZoneDNSSEC'],
        names: [
          ['hostedZoneId', `*${hostedZoneId}`],
          ['id', `*${hostedZoneId}`],
        ],
      },
    };
  }
}
