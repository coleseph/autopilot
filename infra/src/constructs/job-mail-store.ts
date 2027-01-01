import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

/** Way 1: an employer wrote to our address, so ours is the only copy. */
export const APPLICATION_PREFIX = 'application/';
/** Way 2: the person's own rule sent a copy; the original is in their mailbox. */
export const FORWARDING_PREFIX = 'forwarding/';
/** The text version of a message the forwarder cannot send whole (T-1016 section 5): written by the sorter. */
export const TEXT_PREFIX = 'text/';
/**
 * The backstop, in days (T-1013 sections 3.2 and 3.5). Normally a message is gone within minutes.
 * Way 1 has room for a weekly summary, the seven days after it, and seven to spare: a rule of the
 * bucket cannot know that nobody was told yet.
 */
export const BACKSTOP_DAYS = { application: 21, forwarding: 7 } as const;
/** A message older than this is paged on: the sorter should take seconds. */
const OLDEST_MESSAGE_SECONDS = 300;

interface JobMailStoreProps {
  readonly envName: string;
  /** The receipt rules that may write: `arn:aws:ses:…:receipt-rule-set/<set>:receipt-rule/*`. */
  readonly receiptRuleArn: string;
  readonly alarmTopic: sns.ITopic;
  readonly retainData: boolean;
}

type Conditions = Record<string, Record<string, string>>;
const topicNameOf = (envName: string): string => `autopilot-${envName}-job-mail`;

/**
 * Where received mail waits (T-1013 section 3.2): one bucket with a key of its own, and the queue
 * that announces each message. The announcement holds up to 10 KB of headers, subject included, so
 * the topic and both queues use the same key and keep nothing longer than way 2's backstop.
 */
export class JobMailStore extends Construct {
  public readonly key: kms.Key;
  public readonly bucket: s3.Bucket;
  public readonly topic: sns.Topic;
  public readonly queue: sqs.Queue;
  public readonly deadLetters: sqs.Queue;
  private readonly alarmTopic: sns.ITopic;

  constructor(scope: Construct, id: string, props: JobMailStoreProps) {
    super(scope, id);
    const { envName } = props;
    const { account } = Stack.of(this);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    this.alarmTopic = props.alarmTopic;
    const fromSes = {
      StringEquals: { 'aws:SourceAccount': account },
      ArnLike: { 'aws:SourceArn': props.receiptRuleArn },
    };
    this.key = this.makeKey(envName, removalPolicy, fromSes);
    this.bucket = this.makeBucket(removalPolicy, fromSes);
    this.deadLetters = this.makeQueue(envName, removalPolicy);
    this.queue = this.makeQueue(envName, removalPolicy, this.deadLetters);
    this.topic = this.makeTopic(envName, fromSes);
    // The subscription adds the queue policy that lets only this topic send to the queue.
    this.topic.addSubscription(new subs.SqsSubscription(this.queue, { rawMessageDelivery: true }));
    this.pages(envName);
  }

  private makeKey(envName: string, removalPolicy: RemovalPolicy, fromSes: Conditions): kms.Key {
    const { region, account } = Stack.of(this);
    const key = new kms.Key(this, 'Key', {
      alias: `alias/autopilot/${envName}/job-mail`,
      description: `Autopilot ${envName}: received job mail (bucket, topic and queues)`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy,
    });
    // SES stores and announces; SNS fills the queue. Each only from this account and this source.
    for (const [sid, service, conditions] of [
      ['AllowSesToStoreMail', 'ses.amazonaws.com', fromSes],
      [
        'AllowSnsToFillTheQueue',
        'sns.amazonaws.com',
        {
          StringEquals: { 'aws:SourceAccount': account },
          ArnEquals: {
            'aws:SourceArn': `arn:aws:sns:${region}:${account}:${topicNameOf(envName)}`,
          },
        },
      ],
    ] as const)
      key.addToResourcePolicy(
        new iam.PolicyStatement({
          sid,
          principals: [new iam.ServicePrincipal(service)],
          actions: ['kms:GenerateDataKey*', 'kms:Decrypt'],
          resources: ['*'],
          conditions,
        }),
      );

    return key;
  }

  private makeBucket(removalPolicy: RemovalPolicy, fromSes: Conditions): s3.Bucket {
    // No versions, no lock and no access log: deleted has to mean gone, and nothing may name a
    // person. SES encrypts through the bucket's default, not with its own client-side option.
    const bucket = new s3.Bucket(this, 'Bucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.key,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: false,
      removalPolicy,
      lifecycleRules: [
        {
          id: 'backstop-application',
          prefix: APPLICATION_PREFIX,
          expiration: Duration.days(BACKSTOP_DAYS.application),
        },
        {
          id: 'backstop-forwarding',
          prefix: FORWARDING_PREFIX,
          expiration: Duration.days(BACKSTOP_DAYS.forwarding),
        },
        {
          id: 'backstop-text',
          prefix: TEXT_PREFIX,
          expiration: Duration.days(BACKSTOP_DAYS.application),
        },
        { id: 'abort-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
    });
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowSesToStoreMail',
        principals: [new iam.ServicePrincipal('ses.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [APPLICATION_PREFIX, FORWARDING_PREFIX].map((p) =>
          bucket.arnForObjects(`${p}*`),
        ),
        conditions: fromSes,
      }),
    );

    return bucket;
  }

  private makeTopic(envName: string, fromSes: Conditions): sns.Topic {
    const topic = new sns.Topic(this, 'Topic', {
      topicName: topicNameOf(envName),
      masterKey: this.key,
      enforceSSL: true,
    });
    topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowSesToAnnounceMail',
        principals: [new iam.ServicePrincipal('ses.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [topic.topicArn],
        conditions: fromSes,
      }),
    );
    // SNS opens each message for a subscriber, and the key's alarm leaves AWS services out: a second
    // subscriber would read every subject without a sound. Two statements, so that either is enough.
    for (const [sid, notOurs] of [
      ['DenyOtherProtocols', { 'sns:Protocol': 'sqs' }],
      ['DenyOtherSubscribers', { 'sns:Endpoint': this.queue.queueArn }],
    ] as const)
      topic.addToResourcePolicy(
        new iam.PolicyStatement({
          sid,
          effect: iam.Effect.DENY,
          principals: [new iam.AnyPrincipal()],
          actions: ['sns:Subscribe'],
          resources: [topic.topicArn],
          conditions: { StringNotEquals: notOurs },
        }),
      );
    return topic;
  }

  private makeQueue(envName: string, removalPolicy: RemovalPolicy, dead?: sqs.Queue): sqs.Queue {
    return new sqs.Queue(this, dead === undefined ? 'DeadLetters' : 'Queue', {
      queueName: `${topicNameOf(envName)}${dead === undefined ? '-dlq' : ''}`,
      encryptionMasterKey: this.key,
      enforceSSL: true,
      retentionPeriod: Duration.days(BACKSTOP_DAYS.forwarding),
      // Longer than the 20 seconds that sorting one message may take (section 3.3).
      visibilityTimeout: Duration.seconds(120),
      ...(dead === undefined ? {} : { deadLetterQueue: { queue: dead, maxReceiveCount: 5 } }),
      removalPolicy,
    });
  }

  private pages(envName: string): void {
    this.page('OldestMessage', {
      alarmName: `autopilot-${envName}-job-mail-oldest`,
      alarmDescription:
        "Page: an employer's reply has waited over five minutes to be sorted (T-1014 AC 9). See docs/runbooks/inbound-mail.md.",
      metric: this.queue.metricApproximateAgeOfOldestMessage({
        period: Duration.minutes(1),
        statistic: 'Maximum',
      }),
      threshold: OLDEST_MESSAGE_SECONDS,
      evaluationPeriods: 2,
    });
    this.page('DeadLetter', {
      alarmName: `autopilot-${envName}-job-mail-dlq`,
      alarmDescription:
        'Page: a received message failed five times and is not sorted. It is still in the bucket. See docs/runbooks/inbound-mail.md.',
      metric: this.deadLetters.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(1),
        statistic: 'Maximum',
      }),
      threshold: 0,
      evaluationPeriods: 1,
    });
  }

  /** An alarm on the platform's topic; missing data is quiet, since no mail means no metric. */
  public page(
    id: string,
    props: Pick<
      cw.AlarmProps,
      'alarmName' | 'alarmDescription' | 'metric' | 'threshold' | 'evaluationPeriods'
    >,
  ): cw.Alarm {
    const alarm = new cw.Alarm(this, `${id}Alarm`, {
      ...props,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    alarm.addAlarmAction(new cwActions.SnsAction(this.alarmTopic));
    return alarm;
  }
}
