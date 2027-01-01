import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { JobMailStore } from './job-mail-store.js';

/** The host the forwards are sent from (T-1016 section 9): its DKIM domain is exactly the one in `From`. */
export const sendingHost = (domain: string): string => `fwd.${domain}`;
export const mailFromHost = (domain: string): string => `bounce.${sendingHost(domain)}`;
/** The word about one forward is never older than this (section 9: 4 days). */
const EVENT_RETENTION = Duration.days(4);

interface JobMailForwardProps {
  readonly envName: string;
  readonly domain: string;
  readonly zone: route53.IHostedZone;
  readonly store: JobMailStore;
  readonly secretsKey: kms.IKey;
  readonly retainData: boolean;
}

/**
 * What forwarding needs of the cloud (T-1016 section 9), apart from the service: the sending identity
 * `fwd.<mail domain>`, a configuration set of its own, and the queue of SES's word on each forward.
 *
 * - DKIM 2048 bits with signing on; MAIL FROM `bounce.fwd.` with a refusal when its MX is missing; a DMARC
 *   record of its own, because the strict one of the mail domain would fail SPF here.
 * - The configuration set requires TLS, reports reputation, and has no suppression list, so that one hard
 *   bounce of an employer's forward can never stop our notifications. It does not track opens or clicks.
 * - The events go to a topic and a queue under the mail key, four days, with a dead-letter queue. SES puts
 *   up to 10 KB of headers and the recipient into each, so the topic lets nobody else subscribe.
 *
 * The SES tenant has no CloudFormation resource: docs/runbooks/inbound-mail.md has its commands.
 */
export class JobMailForward extends Construct {
  public readonly identity: ses.EmailIdentity;
  public readonly configurationSet: ses.ConfigurationSet;
  public readonly topic: sns.Topic;
  public readonly queue: sqs.Queue;
  public readonly deadLetters: sqs.Queue;
  /** The mark on each forward and the hash of the mailbox it goes to. Read by the sorter and the forwarder. */
  public readonly tripKey: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: JobMailForwardProps) {
    super(scope, id);
    const { envName, domain, zone, store } = props;
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const host = sendingHost(domain);

    this.identity = new ses.EmailIdentity(this, 'Identity', {
      identity: ses.Identity.domain(host),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
      dkimSigning: true,
      mailFromDomain: mailFromHost(domain),
      mailFromBehaviorOnMxFailure: ses.MailFromBehaviorOnMxFailure.REJECT_MESSAGE,
    });
    this.records(zone, host, domain);

    this.configurationSet = new ses.ConfigurationSet(this, 'Set', {
      configurationSetName: `autopilot-${envName}-job-mail-forward`,
      tlsPolicy: ses.ConfigurationSetTlsPolicy.REQUIRE,
      reputationMetrics: true,
      disableSuppressionList: true,
      sendingEnabled: true,
    });

    this.deadLetters = this.queueOf(
      'DeadLetters',
      `${envName}-job-mail-forward-events-dlq`,
      store.key,
      removalPolicy,
    );
    this.queue = this.queueOf(
      'Queue',
      `${envName}-job-mail-forward-events`,
      store.key,
      removalPolicy,
      this.deadLetters,
    );
    this.topic = this.topicOf(envName, store.key);
    this.allow(envName, store.key);
    this.topic.addSubscription(new subs.SqsSubscription(this.queue, { rawMessageDelivery: true }));
    this.configurationSet.addEventDestination('Events', {
      destination: ses.EventDestination.snsTopic(this.topic),
      events: [
        ses.EmailSendingEvent.SEND,
        ses.EmailSendingEvent.DELIVERY,
        ses.EmailSendingEvent.DELIVERY_DELAY,
        ses.EmailSendingEvent.BOUNCE,
        ses.EmailSendingEvent.COMPLAINT,
        ses.EmailSendingEvent.REJECT,
      ],
    });

    // The mark on a forward and the mailbox hash: may be replaced (an old mark then counts as new mail).
    this.tripKey = new secretsmanager.Secret(this, 'TripKey', {
      secretName: `autopilot/${envName}/job-mail-trip-key`,
      description: `Autopilot ${envName}: mark on forwards and hash of mailboxes. Read by the mail sorter and the forwarder only`,
      encryptionKey: props.secretsKey,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy,
    });
  }

  private records(zone: route53.IHostedZone, host: string, domain: string): void {
    const { region } = Stack.of(this);
    const dkim = [
      [this.identity.dkimDnsTokenName1, this.identity.dkimDnsTokenValue1],
      [this.identity.dkimDnsTokenName2, this.identity.dkimDnsTokenValue2],
      [this.identity.dkimDnsTokenName3, this.identity.dkimDnsTokenValue3],
    ] as const;
    dkim.forEach(([name, value], i) => {
      new route53.CnameRecord(this, `Dkim${String(i + 1)}`, {
        zone,
        recordName: name,
        domainName: value,
      });
    });
    const bounce = mailFromHost(domain);
    new route53.MxRecord(this, 'MailFromMx', {
      zone,
      recordName: bounce,
      values: [{ hostName: `feedback-smtp.${region}.amazonses.com`, priority: 10 }],
    });
    new route53.TxtRecord(this, 'MailFromSpf', {
      zone,
      recordName: bounce,
      values: ['v=spf1 include:amazonses.com -all'],
    });
    // Relaxed alignment: `bounce.fwd.` is not `fwd.`, so the strict record of the mail domain would fail SPF.
    new route53.TxtRecord(this, 'Dmarc', {
      zone,
      recordName: `_dmarc.${host}`,
      values: ['v=DMARC1; p=reject; adkim=r; aspf=r'],
    });
  }

  /** SES publishes the events from this set only, and SNS fills the queue from this topic only; both under the mail key. */
  private allow(envName: string, key: kms.Key): void {
    const { account, region } = Stack.of(this);
    const fromSet = {
      StringEquals: { 'aws:SourceAccount': account },
      ArnEquals: {
        'aws:SourceArn': `arn:aws:ses:${region}:${account}:configuration-set/${this.configurationSet.configurationSetName}`,
      },
    };
    this.topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowSesToAnnounceForwards',
        principals: [new iam.ServicePrincipal('ses.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.topic.topicArn],
        conditions: fromSet,
      }),
    );
    for (const [sid, service, conditions] of [
      ['AllowSesToWriteForwardEvents', 'ses.amazonaws.com', fromSet],
      [
        'AllowSnsToFillTheForwardQueue',
        'sns.amazonaws.com',
        {
          StringEquals: { 'aws:SourceAccount': account },
          ArnEquals: {
            'aws:SourceArn': `arn:aws:sns:${region}:${account}:autopilot-${envName}-job-mail-forward-events`,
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
  }

  private queueOf(
    id: string,
    queueName: string,
    key: kms.IKey,
    removalPolicy: RemovalPolicy,
    dead?: sqs.Queue,
  ): sqs.Queue {
    return new sqs.Queue(this, id, {
      queueName: `autopilot-${queueName}`,
      encryptionMasterKey: key,
      enforceSSL: true,
      retentionPeriod: EVENT_RETENTION,
      visibilityTimeout: Duration.seconds(120),
      ...(dead === undefined ? {} : { deadLetterQueue: { queue: dead, maxReceiveCount: 5 } }),
      removalPolicy,
    });
  }

  private topicOf(envName: string, key: kms.IKey): sns.Topic {
    const topic = new sns.Topic(this, 'Topic', {
      topicName: `autopilot-${envName}-job-mail-forward-events`,
      masterKey: key,
      enforceSSL: true,
    });
    // The two statements say the same twice, so that either is enough (as for the mail topic).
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
}
