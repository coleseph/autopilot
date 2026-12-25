import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

export interface NotifyMailProps {
  readonly envName: string;
  /** The sending domain, such as `mail.example.com` (validated in config.ts). */
  readonly domain: string;
  /** Where the dead-letter alarm goes. */
  readonly alarmTopic: sns.ITopic;
  /** The platform's Secrets Manager key, which encrypts the VAPID secret like every other secret. */
  readonly secretsKey: kms.IKey;
  readonly retainData: boolean;
}

/** The address every notification is sent from; the workers' IAM policy pins `ses:FromAddress` to it. */
export const notifyFromAddress = (domain: string): string => `notify@${domain}`;

/**
 * Notification email (T-717 section 9). One SES identity with 2048-bit DKIM and a custom MAIL FROM
 * domain, one configuration set (TLS required, reputation metrics on) that publishes bounces and
 * complaints to SNS, which feeds a KMS-encrypted SQS queue the notify worker drains. Messages that
 * keep failing land in a dead-letter queue with an alarm.
 *
 * The events key is its own key, not the notify key: the notify key opens push secrets and only the
 * notify job may use it, so SES, SNS and SQS never appear in its policy and the "any other caller"
 * alarm stays quiet. Nothing here sends mail: the identity stays unverified until the DNS records
 * (the stack outputs) are added, and until then the workers keep the memory sender. It lives in
 * its own stack: the platform stack is at CloudFormation's 500-resource limit.
 */
export class NotifyMail extends Construct {
  public readonly identity: ses.EmailIdentity;
  public readonly configurationSet: ses.ConfigurationSet;
  public readonly eventsKey: kms.Key;
  public readonly topic: sns.Topic;
  public readonly queue: sqs.Queue;
  public readonly deadLetters: sqs.Queue;
  public readonly deadLetterAlarm: cw.Alarm;
  /** SES pauses the whole account on a bad reputation: bounce rate over 5%, complaints over 0.1%. */
  public readonly reputationAlarms: readonly cw.Alarm[];
  public readonly fromAddress: string;
  /** The web push key pair, `{subject, publicKey, privateKey}` as JSON, set out of band. */
  public readonly vapidSecret: secretsmanager.Secret;
  /** The APNs auth key and ids, `{teamId, keyId, bundleId, privateKey}` as JSON, set out of band (T-934). */
  public readonly apnsSecret: secretsmanager.Secret;
  private readonly secretsKey: kms.IKey;

  constructor(scope: Construct, id: string, props: NotifyMailProps) {
    super(scope, id);
    const { envName, domain } = props;
    const { region, account } = Stack.of(this);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    this.fromAddress = notifyFromAddress(domain);

    this.eventsKey = new kms.Key(this, 'EventsKey', {
      alias: `alias/autopilot/${envName}/mail-events`,
      description: `Autopilot ${envName}: SES bounce and complaint events (SNS and SQS)`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy,
    });
    // SES publishes to the topic, and SNS delivers to the queue; each needs the key for that hop
    // only, and only for this account.
    // Each statement is also pinned to the one source: the configuration set for SES, the topic for
    // SNS. The ARNs are built from the names, since the key cannot depend on the resources it
    // encrypts.
    for (const [sid, service, sourceArn] of [
      [
        'AllowSesToPublishEvents',
        'ses.amazonaws.com',
        `arn:aws:ses:${region}:${account}:configuration-set/autopilot-${envName}-notify`,
      ],
      [
        'AllowSnsToDeliverEvents',
        'sns.amazonaws.com',
        `arn:aws:sns:${region}:${account}:autopilot-${envName}-notify-events`,
      ],
    ] as const) {
      this.eventsKey.addToResourcePolicy(
        new iam.PolicyStatement({
          sid,
          principals: [new iam.ServicePrincipal(service)],
          actions: ['kms:GenerateDataKey*', 'kms:Decrypt'],
          resources: ['*'],
          conditions: {
            StringEquals: { 'aws:SourceAccount': account },
            ArnEquals: { 'aws:SourceArn': sourceArn },
          },
        }),
      );
    }

    this.configurationSet = new ses.ConfigurationSet(this, 'ConfigurationSet', {
      configurationSetName: `autopilot-${envName}-notify`,
      tlsPolicy: ses.ConfigurationSetTlsPolicy.REQUIRE,
      reputationMetrics: true,
      sendingEnabled: true,
    });

    this.identity = new ses.EmailIdentity(this, 'Identity', {
      identity: ses.Identity.domain(domain),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
      mailFromDomain: `bounce.${domain}`,
      mailFromBehaviorOnMxFailure: ses.MailFromBehaviorOnMxFailure.REJECT_MESSAGE,
      configurationSet: this.configurationSet,
    });

    this.topic = new sns.Topic(this, 'EventsTopic', {
      topicName: `autopilot-${envName}-notify-events`,
      masterKey: this.eventsKey,
      enforceSSL: true,
    });
    this.configurationSet.addEventDestination('Events', {
      destination: ses.EventDestination.snsTopic(this.topic),
      events: [ses.EmailSendingEvent.BOUNCE, ses.EmailSendingEvent.COMPLAINT],
    });

    this.deadLetters = new sqs.Queue(this, 'EventsDeadLetters', {
      queueName: `autopilot-${envName}-notify-events-dlq`,
      encryptionMasterKey: this.eventsKey,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
      removalPolicy,
    });
    this.queue = new sqs.Queue(this, 'EventsQueue', {
      queueName: `autopilot-${envName}-notify-events`,
      encryptionMasterKey: this.eventsKey,
      enforceSSL: true,
      // The loop receives with a 60 s visibility timeout; the queue default matches it.
      visibilityTimeout: Duration.seconds(60),
      retentionPeriod: Duration.days(4),
      deadLetterQueue: { queue: this.deadLetters, maxReceiveCount: 5 },
      removalPolicy,
    });
    // The subscription adds the queue policy that lets only this topic send to the queue.
    this.topic.addSubscription(new subs.SqsSubscription(this.queue));

    this.deadLetterAlarm = new cw.Alarm(this, 'EventsDeadLettersAlarm', {
      alarmName: `autopilot-${envName}-notify-events-dlq`,
      alarmDescription:
        'A bounce or complaint event could not be processed after five tries. Suppression may be ' +
        'behind: see docs/runbooks/notify-mail.md.',
      metric: this.deadLetters.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
        statistic: 'Maximum',
      }),
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.deadLetterAlarm.addAlarmAction(new cwActions.SnsAction(props.alarmTopic));

    this.reputationAlarms = [
      ['BounceRate', 'bounce', 0.05],
      ['ComplaintRate', 'complaint', 0.001],
    ].map(([metricName, label, threshold]) => {
      const alarm = new cw.Alarm(this, `Reputation${String(metricName)}Alarm`, {
        alarmName: `autopilot-${envName}-ses-${String(label)}-rate`,
        alarmDescription:
          `SES account ${String(label)} rate is above its limit. SES pauses sending for the whole ` +
          'account if it stays high: see docs/runbooks/notify-mail.md.',
        metric: new cw.Metric({
          namespace: 'AWS/SES',
          metricName: `Reputation.${String(metricName)}`,
          period: Duration.minutes(15),
          statistic: 'Maximum',
        }),
        threshold: Number(threshold),
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction(new cwActions.SnsAction(props.alarmTopic));
      return alarm;
    });

    this.vapidSecret = new secretsmanager.Secret(this, 'Vapid', {
      secretName: `autopilot/${envName}/notify-vapid`,
      description: `Autopilot ${envName}: web push VAPID key pair (set out of band)`,
      encryptionKey: props.secretsKey,
      removalPolicy,
    });
    this.apnsSecret = new secretsmanager.Secret(this, 'Apns', {
      secretName: `autopilot/${envName}/notify-apns`,
      description: `Autopilot ${envName}: Apple push (APNs) auth key and ids (set out of band)`,
      encryptionKey: props.secretsKey,
      removalPolicy,
    });
    this.secretsKey = props.secretsKey;

    // What cole adds at the DNS host (the domain is not in Route 53 yet).
    this.identity.dkimRecords.forEach((r, i) => {
      new CfnOutput(this, `DkimRecord${String(i + 1)}`, {
        description: `DKIM CNAME ${String(i + 1)}: name then value`,
        value: `${r.name} ${r.value}`,
      });
    });
    new CfnOutput(this, 'MailFromRecords', {
      description: 'MAIL FROM records: an MX to the SES feedback host and an SPF TXT',
      value:
        `MX bounce.${domain} 10 feedback-smtp.${region}.amazonses.com; ` +
        `TXT bounce.${domain} "v=spf1 include:amazonses.com ~all"`,
    });
    new CfnOutput(this, 'DmarcRecord', {
      description: 'DMARC TXT to start with (tighten after a clean week)',
      value: `TXT _dmarc.${domain} "v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}"`,
    });
  }

  /** `arn:aws:ses:<region>:<account>:configuration-set/<name>` (the L2 does not expose it). */
  public get configurationSetArn(): string {
    return Stack.of(this).formatArn({
      service: 'ses',
      resource: 'configuration-set',
      resourceName: this.configurationSet.configurationSetName,
    });
  }

  /**
   * What the notify worker needs, and no more: send as the one address through this identity and
   * configuration set, long-poll and delete on the events queue, and open the events key through
   * SQS only. The task role is shared with the other worker loops, so the actions are exact.
   */
  public grantWorkers(role: iam.IRole): void {
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifySendEmail',
        actions: ['ses:SendEmail'],
        resources: [this.identity.emailIdentityArn, this.configurationSetArn],
        conditions: { StringEquals: { 'ses:FromAddress': this.fromAddress } },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyEventsReceive',
        actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes'],
        resources: [this.queue.queueArn],
      }),
    );
    // The task reads the VAPID pair itself at start (the secret is not injected as an environment
    // variable), so the grant is on the task role, for this one secret.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyVapidRead',
        actions: ['secretsmanager:GetSecretValue'],
        resources: [this.vapidSecret.secretArn],
      }),
    );
    // The APNs key is read the same way, by the same role only (T-934 D8).
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyApnsRead',
        actions: ['secretsmanager:GetSecretValue'],
        resources: [this.apnsSecret.secretArn],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyVapidKeyOpen',
        actions: ['kms:Decrypt'],
        resources: [this.secretsKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `secretsmanager.${Stack.of(this).region}.amazonaws.com`,
          },
        },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyEventsKeyOpen',
        actions: ['kms:Decrypt'],
        resources: [this.eventsKey.keyArn],
        conditions: {
          StringEquals: { 'kms:ViaService': `sqs.${Stack.of(this).region}.amazonaws.com` },
        },
      }),
    );
  }

  /** Settings the workers service reads (docs/runbooks/notify-mail.md); none is a secret. */
  public workerEnvironment(): Record<string, string> {
    return {
      SES_FROM_ADDRESS: this.fromAddress,
      SES_CONFIGURATION_SET: this.configurationSet.configurationSetName,
      NOTIFY_EVENTS_QUEUE_URL: this.queue.queueUrl,
      NOTIFY_VAPID_SECRET_ID: this.vapidSecret.secretName,
      NOTIFY_APNS_SECRET_ID: this.apnsSecret.secretName,
    };
  }
}
