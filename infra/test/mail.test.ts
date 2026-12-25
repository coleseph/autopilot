/**
 * Notification email (T-717 part 5, docs/design/T-717.md sections 9 and 13): the SES identity and
 * configuration set, the bounce and complaint path through SNS and a KMS-encrypted queue, the
 * dead-letter alarm, and the workers' narrow grants. Nothing here sends mail.
 */
import type { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { SECRETS_BY_SERVICE } from '../src/constructs/compute.js';
import { notifyFromAddress } from '../src/constructs/mail.js';
import { allStacks, asArray, build, resources, TEST_CONTEXT } from './helpers.js';

const DOMAIN = 'mail.example.com';
const withMail = build({ ...TEST_CONTEXT, devMailDomain: DOMAIN, prodMailDomain: DOMAIN });
const dev = withMail.stacks.dev.mail;
if (dev === undefined) throw new Error('the mail stack is missing');
const t = Template.fromStack(dev);

type Statement = {
  Sid?: string;
  Effect: string;
  Action?: string | string[];
  Resource?: unknown;
  Condition?: unknown;
  Principal?: unknown;
};
const policyStatements = (stack: Stack): { role: string; statement: Statement }[] =>
  resources(stack)
    .filter(([, r]) => r.Type === 'AWS::IAM::Policy')
    .flatMap(([id, r]) =>
      asArray(
        (r.Properties as { PolicyDocument: { Statement: Statement | Statement[] } }).PolicyDocument
          .Statement,
      ).map((statement) => ({ role: id, statement })),
    );
type Res = { Properties: Record<string, unknown> };
const find = (tpl: Template, type: string): Res[] =>
  Object.values(tpl.findResources(type)) as Res[];
const actions = (s: Statement): string[] => asArray(s.Action);

describe('no domain, no mail resources', () => {
  it('the default context creates no SES identity, topic or queue for events', () => {
    for (const stack of allStacks(build())) {
      const types = new Set(resources(stack).map(([, r]) => r.Type));
      expect(types.has('AWS::SES::EmailIdentity')).toBe(false);
      expect(types.has('AWS::SES::ConfigurationSet')).toBe(false);
      expect(types.has('AWS::SQS::Queue')).toBe(false);
    }
  });

  it('the domain must be a lowercase subdomain', () => {
    const cfg = (v: string) => () =>
      loadConfig('dev', (k) => (k === 'devMailDomain' ? v : undefined));
    expect(cfg('mail.example.com')).not.toThrow();
    expect(cfg('example.com')).toThrow(/subdomain/);
    expect(cfg('Mail.Example.com')).toThrow(/subdomain/);
    expect(cfg('mail.example.com; drop')).toThrow(/subdomain/);
  });
});

describe('identity and configuration set', () => {
  it('signs with 2048-bit DKIM and a custom MAIL FROM that rejects on MX failure', () => {
    t.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: DOMAIN,
      DkimSigningAttributes: Match.objectLike({ NextSigningKeyLength: 'RSA_2048_BIT' }),
      MailFromAttributes: {
        MailFromDomain: `bounce.${DOMAIN}`,
        BehaviorOnMxFailure: 'REJECT_MESSAGE',
      },
      ConfigurationSetAttributes: Match.anyValue(),
    });
  });

  it('requires TLS, keeps reputation metrics on, and publishes only bounces and complaints to SNS', () => {
    t.hasResourceProperties('AWS::SES::ConfigurationSet', {
      Name: 'autopilot-dev-notify',
      DeliveryOptions: { TlsPolicy: 'REQUIRE' },
      ReputationOptions: { ReputationMetricsEnabled: true },
    });
    t.hasResourceProperties('AWS::SES::ConfigurationSetEventDestination', {
      EventDestination: Match.objectLike({
        Enabled: true,
        MatchingEventTypes: ['bounce', 'complaint'],
        SnsDestination: Match.anyValue(),
      }),
    });
  });

  it('outputs the DNS records cole adds: three DKIM CNAMEs, MAIL FROM and DMARC', () => {
    const outputs = Object.keys(t.toJSON().Outputs as Record<string, unknown>);
    expect(outputs.filter((o) => /DkimRecord/.test(o))).toHaveLength(3);
    expect(outputs.some((o) => /MailFromRecords/.test(o))).toBe(true);
    expect(outputs.some((o) => /DmarcRecord/.test(o))).toBe(true);
  });
});

describe('bounce and complaint path', () => {
  it('the topic and both queues are encrypted with the events key, over TLS only', () => {
    t.resourceCountIs('AWS::SQS::Queue', 2);
    for (const q of find(t, 'AWS::SQS::Queue')) expect(q.Properties.KmsMasterKeyId).toBeDefined();
    t.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'autopilot-dev-notify-events',
      KmsMasterKeyId: Match.anyValue(),
    });
    const text = JSON.stringify(t.findResources('AWS::SQS::QueuePolicy'));
    expect(text).toContain('aws:SecureTransport');
    expect(JSON.stringify(t.findResources('AWS::SNS::TopicPolicy'))).toContain(
      'aws:SecureTransport',
    );
  });

  it('failures go to a dead-letter queue after five tries, and the queue has an alarm', () => {
    t.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'autopilot-dev-notify-events',
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
      VisibilityTimeout: 60,
    });
    t.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'autopilot-dev-notify-events-dlq',
      MessageRetentionPeriod: 14 * 24 * 3600,
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-dev-notify-events-dlq',
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      AlarmActions: Match.anyValue(),
    });
  });

  it('only this topic may send to the events queue', () => {
    const policies = find(t, 'AWS::SQS::QueuePolicy');
    const sends = policies
      .flatMap((p) =>
        asArray((p.Properties.PolicyDocument as { Statement: Statement | Statement[] }).Statement),
      )
      .filter((s) => actions(s).includes('sqs:SendMessage') && s.Effect === 'Allow');
    expect(sends.length).toBeGreaterThan(0);
    for (const s of sends) {
      expect(JSON.stringify(s.Principal)).toContain('sns.amazonaws.com');
      expect(JSON.stringify(s.Condition)).toContain('aws:SourceArn');
    }
  });

  it('the events key rotates, has its own alias, and trusts SES and SNS for this account only', () => {
    t.hasResourceProperties('AWS::KMS::Alias', { AliasName: 'alias/autopilot/dev/mail-events' });
    const key = find(t, 'AWS::KMS::Key').find((k) =>
      JSON.stringify(k.Properties.KeyPolicy).includes('AllowSesToPublishEvents'),
    );
    expect(key?.Properties.EnableKeyRotation).toBe(true);
    const text = JSON.stringify(key?.Properties.KeyPolicy);
    expect(text).toContain('ses.amazonaws.com');
    expect(text).toContain('sns.amazonaws.com');
    expect(text).toContain('aws:SourceAccount');
    expect(text).toContain('configuration-set/autopilot-dev-notify');
    expect(text).toContain('autopilot-dev-notify-events');
  });

  it('alarms on the SES account bounce rate above 5% and complaint rate above 0.1%', () => {
    for (const [metric, threshold] of [
      ['Reputation.BounceRate', 0.05],
      ['Reputation.ComplaintRate', 0.001],
    ] as const) {
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        Namespace: 'AWS/SES',
        MetricName: metric,
        Statistic: 'Maximum',
        Period: 900,
        Threshold: threshold,
        ComparisonOperator: 'GreaterThanThreshold',
        AlarmActions: Match.anyValue(),
      });
    }
  });

  it('keeps SES, SNS and SQS out of the notify key (push secrets)', () => {
    const platform = Template.fromStack(withMail.stacks.dev.platform);
    const notify = find(platform, 'AWS::KMS::Key').find((k) =>
      JSON.stringify(k.Properties).includes('web push'),
    );
    expect(notify).toBeDefined();
    const text = JSON.stringify(notify?.Properties.KeyPolicy);
    expect(text).not.toMatch(/ses\.amazonaws|sns\.amazonaws|sqs\.amazonaws/);
  });
});

describe('workers grants', () => {
  const found = (name: string) =>
    policyStatements(dev).filter(({ statement }) => statement.Sid === name);

  it('send as one address through this identity and configuration set, nothing wider', () => {
    const [send] = found('NotifySendEmail');
    expect(found('NotifySendEmail')).toHaveLength(1);
    expect(send?.role).toMatch(/Workers/);
    expect(send?.role).not.toMatch(/PrivacyWorkers/);
    expect(actions(send?.statement as Statement)).toEqual(['ses:SendEmail']);
    expect(JSON.stringify(send?.statement.Condition)).toContain(
      `"ses:FromAddress":"${notifyFromAddress(DOMAIN)}"`,
    );
    const resourceText = JSON.stringify(send?.statement.Resource);
    expect(resourceText).toContain('identity');
    expect(resourceText).toContain(':configuration-set/');
    expect(resourceText).not.toContain('"*"');
  });

  it('read and delete events from the one queue, and open its key through SQS only', () => {
    const [recv] = found('NotifyEventsReceive');
    expect(actions(recv?.statement as Statement).sort()).toEqual([
      'sqs:DeleteMessage',
      'sqs:GetQueueAttributes',
      'sqs:ReceiveMessage',
    ]);
    const [open] = found('NotifyEventsKeyOpen');
    expect(actions(open?.statement as Statement)).toEqual(['kms:Decrypt']);
    expect(JSON.stringify(open?.statement.Condition)).toContain('kms:ViaService');
    expect(JSON.stringify(open?.statement.Condition)).toContain('sqs.');
  });

  it('no other role gets any SES or events-queue permission', () => {
    const mailish = policyStatements(dev).filter(({ statement }) =>
      actions(statement).some((a) => a.startsWith('ses:') || a.startsWith('sqs:')),
    );
    expect(mailish.map((m) => m.statement.Sid).sort()).toEqual([
      'NotifyEventsReceive',
      'NotifySendEmail',
    ]);
    for (const m of mailish) {
      expect(m.role).toMatch(/Workers/);
      expect(m.role).not.toMatch(/PrivacyWorkers/);
    }
    const wildcard = policyStatements(dev).filter(({ statement }) =>
      actions(statement).some((a) => a === 'ses:*' || a === 'sqs:*' || a === 'sns:*'),
    );
    expect(wildcard).toEqual([]);
  });

  it('the deployed workers environment names the sender, set and queue', () => {
    const env = dev.mail.workerEnvironment();
    expect(env.SES_FROM_ADDRESS).toBe(`notify@${DOMAIN}`);
    expect(Object.keys(env).sort()).toEqual([
      'NOTIFY_APNS_SECRET_ID',
      'NOTIFY_EVENTS_QUEUE_URL',
      'NOTIFY_VAPID_SECRET_ID',
      'SES_CONFIGURATION_SET',
      'SES_FROM_ADDRESS',
    ]);
  });
});

describe('the VAPID secret', () => {
  it('lives in the mail stack, not the platform stack (which is at the resource limit)', () => {
    t.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'autopilot/dev/notify-vapid' });
    const platform = Template.fromStack(withMail.stacks.dev.platform);
    expect(JSON.stringify(platform.toJSON())).not.toContain('notify-vapid');
  });

  it('is read by the workers task role only, for that one secret, and never injected', () => {
    const reads = policyStatements(dev).filter(({ statement }) =>
      actions(statement).includes('secretsmanager:GetSecretValue'),
    );
    expect(reads.map((r) => r.statement.Sid)).toEqual(['NotifyVapidRead', 'NotifyApnsRead']);
    for (const r of reads) {
      expect(r.role).toMatch(/Workers/);
      expect(r.role).not.toMatch(/PrivacyWorkers/);
    }
    for (const names of Object.values(SECRETS_BY_SERVICE)) {
      expect(names as readonly string[]).not.toContain('notify-vapid');
    }
  });

  it('opens the secrets key through Secrets Manager only', () => {
    const [open] = policyStatements(dev).filter(
      ({ statement }) => statement.Sid === 'NotifyVapidKeyOpen',
    );
    expect(JSON.stringify(open?.statement.Condition)).toContain('secretsmanager.');
  });
});

describe('the APNs secret (T-934)', () => {
  it('is its own secret in the mail stack, named per environment, never injected', () => {
    t.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'autopilot/dev/notify-apns' });
    for (const names of Object.values(SECRETS_BY_SERVICE)) {
      expect(names as readonly string[]).not.toContain('notify-apns');
    }
    expect(JSON.stringify(Template.fromStack(withMail.stacks.dev.platform).toJSON())).not.toContain(
      'notify-apns',
    );
  });

  it('is handed to the workers by id only', () => {
    expect(dev.resolve(dev.mail.workerEnvironment().NOTIFY_APNS_SECRET_ID)).toBeDefined();
    expect(dev.mail.apnsSecret.secretName).toBeDefined();
  });
});

describe('the mail stack depends on the platform, never the reverse', () => {
  it('the platform template mentions nothing from the mail stack', () => {
    const platform = JSON.stringify(Template.fromStack(withMail.stacks.dev.platform).toJSON());
    expect(platform).not.toMatch(/ses:SendEmail|notify-events|EventsQueue/);
    expect(withMail.stacks.dev.platform.dependencies).not.toContain(dev);
    expect(dev.dependencies).toContain(withMail.stacks.dev.platform);
  });
});

describe('vapid public key', () => {
  const cfg = (v: string) =>
    loadConfig('dev', (k) => (k === 'devVapidPublicKey' ? v : undefined)).services.vapidPublicKey;
  it('accepts 87 base64url characters and refuses anything else', () => {
    expect(cfg('B'.repeat(87))).toBe('B'.repeat(87));
    expect(() => cfg('B'.repeat(43))).toThrow(/87-character/);
    expect(() => cfg(`${'B'.repeat(86)}=`)).toThrow();
  });
});

describe('Android push federation settings (T-934)', () => {
  const GOOD = {
    devFcmProjectId: 'autopilot-dev',
    devFcmAudience:
      '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/autopilot-aws/providers/workers',
    devFcmServiceAccount: 'fcm-sender@autopilot-dev.iam.gserviceaccount.com',
  } as Record<string, string>;
  const load = (v: Record<string, string>) => loadConfig('dev', (k) => v[k]).services.fcm;
  it('is off when none is set and on when all three are', () => {
    expect(load({})).toBeUndefined();
    expect(load(GOOD)).toEqual({
      projectId: 'autopilot-dev',
      audience: GOOD.devFcmAudience,
      serviceAccount: GOOD.devFcmServiceAccount,
    });
  });
  it('refuses a partial or malformed group at synth', () => {
    expect(() => load({ devFcmProjectId: 'autopilot-dev' })).toThrow(/set together/);
    expect(() => load({ ...GOOD, devFcmAudience: '//iam.googleapis.com/x' })).toThrow(
      /FcmAudience/,
    );
    expect(() => load({ ...GOOD, devFcmServiceAccount: 'someone@example.com' })).toThrow(
      /service account/,
    );
    expect(() => load({ ...GOOD, devFcmProjectId: 'X' })).toThrow(/project id/);
  });
});

describe('the APNs secret read alarm (T-934)', () => {
  it('counts GetSecretValue on that secret by anyone but the workers role, and pages', () => {
    t.hasResourceProperties('AWS::Logs::MetricFilter', {
      MetricTransformations: [Match.objectLike({ MetricName: 'ApnsSecretReadByOther' })],
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-dev-ApnsSecretReadByOther',
      Threshold: 1,
      TreatMissingData: 'notBreaching',
    });
  });

  it('matches the secret by name, partial ARN and full ARN, and no other secret', () => {
    const filters = t.findResources('AWS::Logs::MetricFilter', {
      Properties: {
        MetricTransformations: [Match.objectLike({ MetricName: 'ApnsSecretReadByOther' })],
      },
    });
    const pattern = JSON.stringify(Object.values(filters)[0]?.Properties.FilterPattern);
    const wildcard = /\$\.requestParameters\.secretId = \\"([^"\\]+)\\"/.exec(pattern)?.[1] ?? '';
    expect(wildcard).toBe('*autopilot/dev/notify-apns*');
    const matches = (id: string): boolean =>
      id.includes(wildcard.slice(1, -1)) && wildcard.startsWith('*') && wildcard.endsWith('*');
    const partial =
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:autopilot/dev/notify-apns';
    expect(matches('autopilot/dev/notify-apns')).toBe(true);
    expect(matches(partial)).toBe(true);
    expect(matches(`${partial}-AbCdEf`)).toBe(true);
    expect(matches('autopilot/dev/notify-vapid')).toBe(false);
  });
});
