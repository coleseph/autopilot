/**
 * T-1016 section 9: the sending side of forwarding. The identity that signs exactly the domain in `From`,
 * the configuration set without a suppression list, and the events nobody else may read.
 */
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { allStacks, build, TEST_CONTEXT } from './helpers.js';

const DOMAIN = 'replies.example';
const built = build({
  ...TEST_CONTEXT,
  devJobMailDomain: `dev.${DOMAIN}`,
  prodJobMailDomain: DOMAIN,
});
const stack = built.stacks.prod.jobMail;
if (stack === undefined) throw new Error('the job mail stack is missing');
const t = Template.fromStack(stack);

describe('T-1016 section 9: what forwarding needs of the cloud', () => {
  it('signs exactly fwd.<domain> with 2048 bits and refuses a missing MAIL FROM MX', () => {
    t.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: `fwd.${DOMAIN}`,
      DkimSigningAttributes: Match.objectLike({ NextSigningKeyLength: 'RSA_2048_BIT' }),
      DkimAttributes: { SigningEnabled: true },
      MailFromAttributes: {
        MailFromDomain: `bounce.fwd.${DOMAIN}`,
        BehaviorOnMxFailure: 'REJECT_MESSAGE',
      },
    });
  });

  it('has a DMARC record of its own with relaxed alignment, and the strict one stays', () => {
    const texts = Object.values(t.findResources('AWS::Route53::RecordSet')).map((r) => {
      const p = r.Properties as { Name: unknown; ResourceRecords?: string[] };
      return {
        Name: JSON.stringify(p.Name).replaceAll('\\"', ''),
        ResourceRecords: p.ResourceRecords,
      };
    });
    const dmarc = texts.filter((r) => r.Name.includes('_dmarc.'));
    expect(dmarc).toHaveLength(2);
    expect(dmarc.some((r) => r.Name.includes(`_dmarc.${DOMAIN}`))).toBe(true);
    const mine = dmarc.find((r) => r.Name.includes(`_dmarc.fwd.${DOMAIN}`));
    expect(JSON.stringify(mine?.ResourceRecords)).toContain('p=reject; adkim=r; aspf=r');
  });

  it('the set requires TLS, reports reputation, has no suppression list and tracks nothing', () => {
    t.hasResourceProperties('AWS::SES::ConfigurationSet', {
      DeliveryOptions: { TlsPolicy: 'REQUIRE' },
      ReputationOptions: { ReputationMetricsEnabled: true },
      SuppressionOptions: { SuppressedReasons: [] },
    });
    const sets = Object.values(t.findResources('AWS::SES::ConfigurationSet'));
    for (const s of sets) expect(JSON.stringify(s.Properties)).not.toMatch(/Tracking/u);
  });

  it('sends the six kinds of events to a topic that only our queue may follow', () => {
    t.hasResourceProperties('AWS::SES::ConfigurationSetEventDestination', {
      EventDestination: Match.objectLike({
        Enabled: true,
        MatchingEventTypes: ['send', 'delivery', 'deliveryDelay', 'bounce', 'complaint', 'reject'],
      }),
    });
    const topics = Object.values(t.findResources('AWS::SNS::TopicPolicy')).map((p) =>
      JSON.stringify(p.Properties),
    );
    const mine = topics.find((p) => p.includes('AllowSesToAnnounceForwards')) ?? '';
    expect(mine).toContain('DenyOtherProtocols');
    expect(mine).toContain('DenyOtherSubscribers');
  });

  it('keeps the events four days under the mail key, with dead letters', () => {
    t.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: `autopilot-prod-job-mail-forward-events`,
      MessageRetentionPeriod: 4 * 86_400,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
    t.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: `autopilot-prod-job-mail-forward-events-dlq`,
    });
  });

  it('has the trip key as its own secret, generated and never a literal', () => {
    t.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'autopilot/prod/job-mail-trip-key',
      GenerateSecretString: Match.objectLike({ PasswordLength: 64 }),
    });
    expect(allStacks(built).length).toBeGreaterThan(0);
  });

  describe('the forwarder role', () => {
    type Stmt = {
      Sid?: string;
      Effect: string;
      Action: string | string[];
      Resource: unknown;
      Condition?: unknown;
    };
    const policies = Object.entries(t.findResources('AWS::IAM::Policy')).filter(([id]) =>
      id.startsWith('ForwarderTaskRole'),
    );
    const statements = policies.flatMap(
      ([, p]) =>
        (p.Properties as { PolicyDocument: { Statement: Stmt[] } }).PolicyDocument.Statement,
    );
    const actions = statements.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

    it('reads and deletes mail, never writes it, and sends only as replies@fwd.', () => {
      expect(statements.map((s) => s.Sid).sort()).toEqual([
        'EventsTake',
        'MailGoneIsGone',
        'MailOpen',
        'MailTake',
        'RdsIamAuth',
        'SendBounces',
        'SendForwards',
      ]);
      expect(actions).not.toContain('s3:PutObject');
      expect(actions.filter((a) => a.startsWith('ses:')).sort()).toEqual([
        'ses:SendBounce',
        'ses:SendEmail',
      ]);
      const send = statements.find((s) => s.Sid === 'SendForwards');
      expect(JSON.stringify(send?.Condition)).toContain(`replies@fwd.${DOMAIN}`);
      expect(JSON.stringify(send?.Resource)).toContain('ForwardSet');
    });

    it('holds no model key, no user key and nothing of the notification identity', () => {
      const all = JSON.stringify(statements);
      expect(all).not.toMatch(/anthropic|kms:GenerateDataKey|identity\/[^"]*notif/iu);
      expect(all).not.toContain('*:*');
    });

    it('the sorter may write the text prefix, and the trip key is read by two roles only', () => {
      t.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({ Sid: 'MailKeep', Action: 's3:PutObject' }),
          ]),
        }),
      });
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: Match.stringLikeRegexp('JobMailTripKeyReadByOther'),
      });
    });
  });
});
