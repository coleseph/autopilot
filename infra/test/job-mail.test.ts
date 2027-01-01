/**
 * T-1014 part 1: the job mail stack. The domain that must never lapse, the gate that runs before a
 * message is stored, the store with its two backstops, who may open it, and what pages.
 */
import { readFileSync } from 'node:fs';
import type { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { JOB_MAIL_GATE_LOGIN } from '../src/constructs/job-mail-gate.js';
import { BACKSTOP_DAYS } from '../src/constructs/job-mail-store.js';
import { jobMailDomainScp, jobMailDomainScpJson } from '../src/org-guardrails.js';
import { allStacks, asArray, build, resources, TEST_CONTEXT } from './helpers.js';

const DOMAIN = 'replies.example';
const built = build({
  ...TEST_CONTEXT,
  devJobMailDomain: `dev.${DOMAIN}`,
  prodJobMailDomain: DOMAIN,
});
const need = (s: Stack | undefined): Stack => {
  if (s === undefined) throw new Error('the job mail stack is missing');
  return s;
};
const prodStack = need(built.stacks.prod.jobMail);
const prod = Template.fromStack(prodStack);
const dev = Template.fromStack(need(built.stacks.dev.jobMail));

type Statement = {
  Sid?: string;
  Effect: string;
  Action?: string | string[];
  Resource?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
  Principal?: unknown;
};
const statementsOf = (type: string, field: string, of = ''): Statement[] =>
  Object.entries(prod.findResources(type)).flatMap(([id, r]) =>
    !id.startsWith(of)
      ? []
      : asArray(
          (
            (r as { Properties: Record<string, { Statement: Statement[] }> }).Properties[field] ?? {
              Statement: [],
            }
          ).Statement,
        ),
  );

const trailFilters = (): string[] =>
  Object.values(prod.findResources('AWS::Logs::MetricFilter')).map((r) =>
    JSON.stringify((r as { Properties: { FilterPattern: unknown } }).Properties.FilterPattern),
  );

describe('T-1014: no domain, no job mail', () => {
  it('the default context builds none of it', () => {
    for (const s of Object.values(build().stacks)) expect(s.jobMail).toBeUndefined();
  });

  it('the domain stands apart from the product and from the notifications', () => {
    const cfg = (values: Record<string, string>) => () => loadConfig('dev', (k) => values[k]);
    expect(cfg({ devJobMailDomain: DOMAIN, devDomain: 'product.example' })).not.toThrow();
    expect(cfg({ devJobMailDomain: 'Replies.example' })).toThrow(/lowercase/);
    expect(cfg({ devJobMailDomain: 'mail.p.example', devDomain: 'p.example' })).toThrow(/apart/);
    expect(cfg({ devJobMailDomain: 'p.example', devMailDomain: 'mail.p.example' })).toThrow(
      /apart/,
    );
    expect(cfg({ devJobMailDomain: DOMAIN, devRegion: 'us-west-2' })).toThrow(/us-east-1/);
  });
});

describe('T-1014: the domain (section 9)', () => {
  it('keeps the zone and the DNSSEC key even when the stack goes, in every environment', () => {
    for (const t of [prod, dev]) {
      t.hasResource('AWS::Route53::HostedZone', { DeletionPolicy: 'Retain' });
      t.hasResource('AWS::KMS::Key', {
        DeletionPolicy: 'Retain',
        Properties: Match.objectLike({ KeySpec: 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY' }),
      });
      t.resourceCountIs('AWS::Route53::DNSSEC', 1);
      t.hasResourceProperties('AWS::Route53::KeySigningKey', { Status: 'ACTIVE' });
    }
  });

  it('receives on both hosts and lets neither send', () => {
    for (const host of [DOMAIN, `in.${DOMAIN}`]) {
      prod.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: `${host}.`,
        Type: 'MX',
        ResourceRecords: ['10 inbound-smtp.us-east-1.amazonaws.com'],
      });
      prod.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: `${host}.`,
        Type: 'TXT',
        ResourceRecords: ['"v=spf1 -all"'],
      });
    }
    prod.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: `_dmarc.${DOMAIN}.`,
      ResourceRecords: [Match.stringLikeRegexp('p=reject; sp=reject')],
    });
  });

  it('the organization policy file is the one in code, and spares no role that someone could make', () => {
    const file = readFileSync(new URL('../org/job-mail-domain.scp.json', import.meta.url), 'utf8');
    expect(JSON.parse(file)).toEqual(JSON.parse(jobMailDomainScpJson()));
    const [domain, key] = jobMailDomainScp().Statement;
    expect(domain?.Action).toEqual(
      expect.arrayContaining([
        'route53domains:DeleteDomain',
        'route53domains:UpdateDomainContact',
        'route53domains:RetrieveDomainAuthCode',
        'route53domains:DisassociateDelegationSignerFromDomain',
        'route53:DeleteHostedZone',
        'route53:DeactivateKeySigningKey',
      ]),
    );
    expect(key?.Action).toContain('secretsmanager:PutSecretValue');
    for (const s of jobMailDomainScp().Statement) expect(s.Condition).toBeUndefined();
  });

  it('the policy names the address key by the name it is deployed with, and its recipe stays', () => {
    const [name] = Object.values(
      prod.findResources('AWS::SecretsManager::Secret', {
        // CloudFormation makes a new value when this block changes, and every address would break.
        Properties: { GenerateSecretString: { ExcludePunctuation: true, PasswordLength: 64 } },
      }),
    ).map((r) => (r as { Properties: { Name: string } }).Properties.Name);
    expect(name).toBe('autopilot/prod/job-mail-address-key');
    expect(jobMailDomainScp().Statement[1]?.Resource).toEqual([
      `arn:aws:secretsmanager:*:*:secret:${name ?? ''}-*`,
    ]);
  });
});

type Rule = {
  Name: string;
  Recipients: string[];
  ScanEnabled: boolean;
  Actions: {
    LambdaAction?: { InvocationType: string };
    S3Action?: { ObjectKeyPrefix: string; KmsKeyArn?: string };
  }[];
};

describe('T-1014 AC 6: the gate runs before a message is stored', () => {
  it('each way has a rule of its own: the gate, waited for, and only then the bucket', () => {
    const rules = Object.values(prod.findResources('AWS::SES::ReceiptRule')).map(
      (r) => (r as { Properties: { Rule: Rule } }).Properties.Rule,
    );
    expect(
      rules.map((r) => [r.Recipients, r.Actions.map((a) => a.S3Action?.ObjectKeyPrefix ?? 'gate')]),
    ).toEqual([
      [[DOMAIN], ['gate', 'application/']],
      [[`in.${DOMAIN}`], ['gate', 'forwarding/']],
    ]);
    for (const rule of rules) {
      expect(rule.ScanEnabled).toBe(true);
      expect(rule.Actions[0]?.LambdaAction?.InvocationType).toBe('RequestResponse');
      // SES's own client-side encryption would be a format our reader cannot open.
      expect(rule.Actions[1]?.S3Action?.KmsKeyArn).toBeUndefined();
    }
  });

  it('SES may call the gate, store and announce only from this account and this rule set', () => {
    const arn = 'arn:aws:ses:us-east-1:222222222222:receipt-rule-set/autopilot-prod-job-mail';
    prod.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'ses.amazonaws.com',
      SourceAccount: '222222222222',
      SourceArn: `${arn}:receipt-rule/*`,
    });
    const ses = [
      ...statementsOf('AWS::S3::BucketPolicy', 'PolicyDocument'),
      ...statementsOf('AWS::SNS::TopicPolicy', 'PolicyDocument'),
      ...statementsOf('AWS::KMS::Key', 'KeyPolicy'),
    ].filter(
      (s) =>
        JSON.stringify(s.Principal) === '{"Service":"ses.amazonaws.com"}' &&
        // Forwarding's own statements come from its configuration set (job-mail-forward.test.ts).
        !JSON.stringify(s.Condition).includes('configuration-set'),
    );
    expect(ses).toHaveLength(3);
    for (const s of ses)
      expect(s.Condition).toEqual({
        StringEquals: { 'aws:SourceAccount': '222222222222' },
        ArnLike: { 'aws:SourceArn': `${arn}:receipt-rule/*` },
      });
  });

  it('T-1014 AC 8: the gate holds its log, one secret and one login; no bucket, queue or sending', () => {
    const allowed = statementsOf('AWS::IAM::Policy', 'PolicyDocument', 'GateRole').filter(
      (s) => s.Effect === 'Allow',
    );
    expect(allowed.map((s) => s.Sid).sort()).toEqual([
      'AddressKeyOpen',
      'AddressKeyRead',
      'GateDatabaseLogin',
      'OwnLogsOnly',
      'VpcAttach',
    ]);
    for (const action of allowed.flatMap((s) => asArray(s.Action)))
      expect(action).not.toMatch(/^(s3|ses|sqs|sns|lambda|sts|iam):|\*/u);
    expect(JSON.stringify(allowed.find((s) => s.Sid === 'GateDatabaseLogin')?.Resource)).toContain(
      `/${JOB_MAIL_GATE_LOGIN}`,
    );
    // The organization policy lets only roles with such a name log in to the database.
    prod.hasResourceProperties('AWS::IAM::Role', { RoleName: 'autopilot-prod-mail-gate-task' });
  });

  it('has few instances, and reaches Postgres and the VPC endpoints only', () => {
    prod.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs26.x',
      ReservedConcurrentExecutions: 10,
      Timeout: 20,
      Environment: {
        Variables: Match.objectLike({ JOB_MAIL_DOMAIN: DOMAIN, DB_USER: JOB_MAIL_GATE_LOGIN }),
      },
    });
    const ports = resources(prodStack)
      .filter(([, r]) => /SecurityGroup(Egress|Ingress)?$/u.test(r.Type))
      .flatMap(([, r]) => [
        r.Properties ?? {},
        ...((r.Properties?.['SecurityGroupEgress'] as Record<string, unknown>[] | undefined) ?? []),
      ])
      .flatMap((p) => (p['FromPort'] === undefined ? [] : [p['FromPort']]));
    expect(new Set(ports)).toEqual(new Set([443, 5432]));
  });
});

describe('T-1014 AC 3: the store lets go of everything', () => {
  it('deletes way 1 after 21 days and way 2 after 7 whatever happens, and keeps no version', () => {
    expect(BACKSTOP_DAYS).toEqual({ application: 21, forwarding: 7 });
    // The store's bucket, and the readable copies' own (T-1015).
    prod.resourceCountIs('AWS::S3::Bucket', 2);
    prod.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: Match.absent(),
      ObjectLockConfiguration: Match.absent(),
      ReplicationConfiguration: Match.absent(),
      LoggingConfiguration: Match.absent(),
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({ Prefix: 'application/', ExpirationInDays: 21, Status: 'Enabled' }),
          Match.objectLike({ Prefix: 'forwarding/', ExpirationInDays: 7, Status: 'Enabled' }),
        ]),
      },
    });
  });

  it('nobody but our queue may subscribe, since SNS would open each subject for them', () => {
    const denies = statementsOf('AWS::SNS::TopicPolicy', 'PolicyDocument').filter(
      (s) =>
        JSON.stringify(s).includes('sns:Subscribe') &&
        JSON.stringify(s.Resource).includes('StoreTopic'),
    ) as { Effect: string; Condition: { StringNotEquals: Record<string, unknown> } }[];
    expect(denies.map((d) => d.Effect)).toEqual(['Deny', 'Deny']);
    expect(denies[0]?.Condition.StringNotEquals).toEqual({ 'sns:Protocol': 'sqs' });
    expect(JSON.stringify(denies[1]?.Condition.StringNotEquals['sns:Endpoint'])).toMatch(
      /StoreQueue/u,
    );
  });

  it('the announcement carries a subject: the same key for the topic and both queues, 7 days', () => {
    const queues = Object.entries(prod.findResources('AWS::SQS::Queue'))
      .filter(([id]) => id.startsWith('Store'))
      .map(([, r]) => (r as { Properties: Record<string, unknown> }).Properties);
    expect(queues).toHaveLength(2);
    const [topic] = Object.entries(prod.findResources('AWS::SNS::Topic'))
      .filter(([id]) => id.startsWith('Store'))
      .map(([, r]) => r) as {
      Properties: { KmsMasterKeyId: unknown };
    }[];
    const topicKey = JSON.stringify(topic?.Properties.KmsMasterKeyId);
    expect(topicKey).toMatch(/StoreKey/u);
    for (const q of queues) {
      expect(q['MessageRetentionPeriod']).toBe(7 * 86_400);
      expect(JSON.stringify(q['KmsMasterKeyId'])).toMatch(/StoreKey/u);
    }
  });

  it('names no person or address in what it keeps for good', () => {
    prod.hasResource('AWS::SecretsManager::Secret', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({ Name: 'autopilot/prod/job-mail-address-key' }),
    });
    prod.resourceCountIs('AWS::SecretsManager::RotationSchedule', 0);
  });
});

describe('T-1014 AC 9: what pages', () => {
  const alarms = Object.values(prod.findResources('AWS::CloudWatch::Alarm')).map(
    (r) => (r as { Properties: Record<string, unknown> }).Properties,
  );

  it('the oldest waiting message over five minutes, and anything that failed five times', () => {
    expect(alarms).toContainEqual(
      expect.objectContaining({
        AlarmName: 'autopilot-prod-job-mail-oldest',
        MetricName: 'ApproximateAgeOfOldestMessage',
        Threshold: 300,
      }),
    );
    expect(alarms).toContainEqual(
      expect.objectContaining({ AlarmName: 'autopilot-prod-job-mail-dlq', Threshold: 0 }),
    );
  });

  it('a gate that fails, is slow, blind or cannot read, a changed path, and tried addresses', () => {
    expect(alarms.map((a) => a['AlarmName']).sort()).toEqual([
      'autopilot-prod-JobMailAddressKeyReadByOther',
      'autopilot-prod-JobMailCopyKeyMadeByOther',
      'autopilot-prod-JobMailCopyKeyManyOpens',
      'autopilot-prod-JobMailCopyKeyOpenedByOther',
      'autopilot-prod-JobMailKeyUsedByOther',
      'autopilot-prod-JobMailSetupKeyMadeByOther',
      'autopilot-prod-JobMailSetupKeyManyOpens',
      'autopilot-prod-JobMailSetupKeyOpenedByOther',
      'autopilot-prod-JobMailTripKeyReadByOther',
      'autopilot-prod-job-mail-dlq',
      'autopilot-prod-job-mail-gate-blind',
      'autopilot-prod-job-mail-gate-errors',
      'autopilot-prod-job-mail-gate-slow',
      'autopilot-prod-job-mail-gate-unreadable',
      'autopilot-prod-job-mail-oldest',
      'autopilot-prod-job-mail-path-changed',
      'autopilot-prod-job-mail-unknown',
    ]);
    for (const a of alarms) expect(a['AlarmActions']).toHaveLength(1);
  });

  it('one message of either way judged without the database is enough to page', () => {
    const blind = alarms.find((a) => a['AlarmName'] === 'autopilot-prod-job-mail-gate-blind');
    const metrics = JSON.stringify(blind?.['Metrics']);
    for (const reason of ['no_record_kept', 'no_record_stopped']) expect(metrics).toContain(reason);
    expect(blind).toMatchObject({ Threshold: 0, EvaluationPeriods: 1 });
  });

  it('a change to where the mail goes, whoever makes it', () => {
    const changes = trailFilters().filter((p) => !p.includes('Decrypt'));
    for (const [event, ours] of [
      ['SetActiveReceiptRuleSet', 'ses.amazonaws.com'],
      ['UpdateReceiptRule', 'ses.amazonaws.com'],
      ['Subscribe', 'StoreTopic'],
      ['PutBucketPolicy', 'StoreBucket'],
      ['PutBucketLifecycle', 'StoreBucket'],
      ['ChangeResourceRecordSets', 'DnsZone'],
    ] as const) {
      const pattern = changes.find((p) => p.includes(`= \\"${event}\\"`));
      expect(pattern, event).toContain(ours);
      // Nobody is spared, and CloudWatch takes no pattern of over 1,024 characters.
      expect(pattern).not.toContain('userIdentity');
      expect(pattern?.length).toBeLessThan(1000);
    }
  });

  it('any role but the two mail services that uses the key, and no AWS service that must', () => {
    const pattern =
      trailFilters().find((p) => p.includes('Decrypt') && p.includes('mail-workers')) ?? '';
    expect(pattern).toContain('autopilot-prod-mail-workers-task');
    expect(pattern).toContain('autopilot-prod-mail-forwarder-task');
    expect(pattern).toContain('AWSService');
    expect(pattern).toContain('GenerateDataKey');
  });
});

describe('T-1014: the stack stands alone', () => {
  it('nothing in it may send mail, and only the services stack may depend on it', () => {
    // Only the forwarder's role may send (T-1016 section 9; job-mail-forward.test.ts says how).
    const others = Object.entries(prod.toJSON().Resources as Record<string, unknown>).filter(
      ([id]) => !id.startsWith('ForwarderTaskRole'),
    );
    expect(JSON.stringify(others)).not.toMatch(/ses:Send/u);
    // Or whoever may send from the account could write as a person's address and pass DMARC.
    prod.hasResourceProperties('AWS::SES::EmailIdentity', {
      DkimAttributes: { SigningEnabled: false },
    });
    for (const s of allStacks(built))
      if (!/-(job-mail|services)$/u.test(s.stackName))
        expect(s.dependencies.map((d) => d.stackName).join()).not.toContain('job-mail');
  });

  it('synthesizes with no unacknowledged cdk-nag finding', () => {
    expect(() => built.app.synth()).not.toThrow();
  });
});

describe('T-1015: the readable copy has a bucket and a key of its own', () => {
  const policies = Object.values(prod.findResources('AWS::IAM::ManagedPolicy')) as {
    Properties: { PolicyDocument: { Statement: Statement[] } };
  }[];
  const statements = (sid: string) =>
    policies.flatMap((p) => p.Properties.PolicyDocument.Statement).filter((s) => s.Sid === sid);
  const text = (x: unknown) => JSON.stringify(x);

  it('a bucket with a backstop of 8 days, no versions and public access blocked', () => {
    const buckets = Object.entries(prod.findResources('AWS::S3::Bucket')).filter(([id]) =>
      id.includes('Copies'),
    );
    expect(buckets).toHaveLength(1);
    const props = (buckets[0]?.[1] as { Properties: Record<string, unknown> }).Properties;
    expect(text(props['LifecycleConfiguration'])).toContain('"ExpirationInDays":8');
    expect(props['VersioningConfiguration']).toBeUndefined();
    expect(text(props['PublicAccessBlockConfiguration'])).toContain('"BlockPublicAcls":true');
  });

  it('the sorter may write and delete copies and make a key, and cannot read or open', () => {
    const all = [statements('CopyWrite'), statements('CopyMakeKey'), statements('CopySealViaS3')];
    expect(all.flat()).toHaveLength(3);
    const actions = all.flat().flatMap((s) => asArray(s.Action));
    expect(actions.sort()).toEqual(
      ['kms:GenerateDataKey', 'kms:GenerateDataKey', 's3:DeleteObject', 's3:PutObject'].sort(),
    );
    expect(text(all)).not.toMatch(/GetObject|kms:Decrypt/u);
  });

  it('the API may read a copy and open its key, with nothing on the mail bucket or its key', () => {
    const api = [statements('CopyRead'), statements('CopyOpenKey'), statements('CopyOpenViaS3')];
    const actions = api.flat().flatMap((s) => asArray(s.Action));
    expect(actions.sort()).toEqual(['kms:Decrypt', 'kms:Decrypt', 's3:GetObject']);
    expect(text(api)).not.toMatch(/PutObject|DeleteObject|ListBucket|GenerateDataKey/u);
    expect(text(api)).not.toContain('StoreBucket');
    expect(text(api)).not.toContain('StoreKey');
    expect(text(statements('CopyOpenKey'))).toContain('job_mail_copy');
  });

  it('the policy is attached from this stack to the API role', () => {
    const roles = Object.values(prod.findResources('AWS::IAM::Role')).map(text).join();
    // The API's role stands in the platform stack, so this stack adds a policy and not the role.
    expect(roles).not.toContain('autopilot-prod-api-task');
    expect(text(prod.toJSON())).toContain('autopilot-prod-api-task');
  });

  it('neither alarm on the key spares a third role', () => {
    const patterns = trailFilters().filter(
      (p) => p.includes('Decrypt') || p.includes('GenerateDataKey'),
    );
    const opens = patterns.find(
      (p) => p.includes('autopilot-prod-api-task') && !p.includes('mail-workers'),
    );
    const makes = patterns.find(
      (p) => p.includes('autopilot-prod-mail-workers-task') && !p.includes('forwarder'),
    );
    expect(opens).toBeDefined();
    expect(makes).toBeDefined();
    for (const p of [opens, makes]) expect(p).toContain('sessionIssuer');
  });

  it('a change to the copy bucket pages like a change to the mail bucket', () => {
    const changes = trailFilters().filter((p) => p.includes('PutBucketPolicy'));
    expect(changes.some((p) => p.includes('Copies'))).toBe(true);
  });

  /** Logical ids of the policies that let a principal read one of the two address secrets. */
  const readersOf = (secret: string): string[] =>
    ['AWS::IAM::Policy', 'AWS::IAM::ManagedPolicy'].flatMap((type) =>
      Object.entries(prod.findResources(type))
        .filter(([, r]) =>
          asArray(
            (r as { Properties: { PolicyDocument: { Statement: Statement[] } } }).Properties
              .PolicyDocument.Statement,
          ).some(
            (st) =>
              JSON.stringify(st.Action).includes('secretsmanager:GetSecretValue') &&
              JSON.stringify(st.Resource).includes(secret),
          ),
        )
        .map(([id]) => id),
    );

  it('T-1017: the address key is read by the gate, the sorter’s and the API’s execution roles, and no one else', () => {
    const readers = readersOf('AddressKey');
    expect(readers).toHaveLength(3);
    expect(readers.some((id) => id.startsWith('GateRole') || id.startsWith('GateFn'))).toBe(true);
    expect(readers.some((id) => id.startsWith('SorterExecutionRole'))).toBe(true);
    expect(readers.some((id) => id.startsWith('ApiAddressKeyPolicy'))).toBe(true);
    // The pages of the alarm: any other caller of GetSecretValue on it.
    expect(trailFilters().some((p) => p.includes('job-mail-address-key'))).toBe(true);
  });

  it('T-1017: the message key is read by the sorter’s execution role only', () => {
    const readers = readersOf('MessageKey');
    expect(readers).toHaveLength(1);
    expect(readers[0]).toMatch(/^SorterExecutionRole/);
  });
});
