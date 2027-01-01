import { Match, Template } from 'aws-cdk-lib/assertions';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RETENTION, loadConfig } from '../src/config.js';
import { SECRETS_BY_SERVICE } from '../src/constructs/compute.js';
import { TOKEN_SIGNING } from '../src/constructs/keys.js';
import { USER_OBJECT_PREFIXES } from '../src/constructs/storage.js';
import { APP_SECRET_NAMES } from '../src/constructs/secrets.js';
import {
  allStacks,
  asArray,
  build,
  GMAIL_CONTEXT,
  nestedStacks,
  resources,
  TEST_CONTEXT,
} from './helpers.js';

const built = build();
const stacks = allStacks(built);
const OPEN = new Set(['0.0.0.0/0', '::/0']);

type Rule = {
  CidrIp?: string;
  CidrIpv6?: string;
  FromPort?: number;
  ToPort?: number;
  GroupId?: unknown;
};
type Statement = {
  Effect: string;
  Action?: string | string[];
  NotAction?: unknown;
  Principal?: unknown;
  Resource?: unknown;
};

function statementsOf(props: Record<string, unknown>): Statement[] {
  const docs: unknown[] = [];
  if (props.PolicyDocument) docs.push(props.PolicyDocument);
  for (const p of asArray(props.Policies as { PolicyDocument: unknown }[] | undefined))
    docs.push(p.PolicyDocument);
  return docs.flatMap((d) => asArray((d as { Statement: Statement | Statement[] }).Statement));
}

/** T-863: exactly the two statements that erase visitors' files, in the two buckets, below guests/. */
function expectGuestFilesOnly(found: readonly Statement[]): void {
  expect(found.map((st) => asArray(st.Action))).toEqual([
    ['s3:DeleteObject', 's3:DeleteObjectVersion'],
    ['s3:ListBucketVersions'],
  ]);
  const objects = asArray(found[0]?.Resource as unknown[]).map((r) => JSON.stringify(r));
  expect(objects).toHaveLength(2);
  expect(objects.every((r) => r.includes('"/guests/*"'))).toBe(true);
  expect((found[1] as { Condition?: unknown }).Condition).toEqual({
    StringLike: { 's3:prefix': 'guests/*' },
  });
}

describe('AC2: no security group open to the internet except the load balancer on 443', () => {
  it.each(stacks.map((s) => [s.stackName, s] as const))('%s', (_name, stack) => {
    const offenders: string[] = [];
    for (const [id, res] of resources(stack)) {
      const rules: Rule[] =
        res.Type === 'AWS::EC2::SecurityGroup'
          ? asArray(res.Properties?.SecurityGroupIngress as Rule[] | undefined)
          : res.Type === 'AWS::EC2::SecurityGroupIngress'
            ? [res.Properties as Rule]
            : [];
      for (const r of rules) {
        if (!OPEN.has(r.CidrIp ?? '') && !OPEN.has(r.CidrIpv6 ?? '')) continue;
        const isAlb443 = id.startsWith('EdgeSg') && r.FromPort === 443 && r.ToPort === 443;
        if (!isAlb443) offenders.push(`${id} ${JSON.stringify(r)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the load balancer security group does allow 443 from the internet', () => {
    Template.fromStack(built.stacks.prod.platform).hasResourceProperties(
      'AWS::EC2::SecurityGroup',
      {
        GroupDescription: 'Public load balancer: HTTPS 443 from the internet',
        SecurityGroupIngress: [
          { CidrIp: '0.0.0.0/0', FromPort: 443, ToPort: 443, IpProtocol: 'tcp' },
        ],
      },
    );
  });
});

describe('AC3: IAM review — no wildcard actions', () => {
  it.each(stacks.map((s) => [s.stackName, s] as const))(
    '%s identity policies list exact actions',
    (_n, stack) => {
      const offenders: string[] = [];
      for (const [id, res] of resources(stack)) {
        if (!['AWS::IAM::Policy', 'AWS::IAM::Role', 'AWS::IAM::ManagedPolicy'].includes(res.Type))
          continue;
        for (const st of statementsOf(res.Properties ?? {})) {
          if (st.NotAction !== undefined) offenders.push(`${id}: NotAction`);
          for (const a of asArray(st.Action)) {
            if (st.Effect === 'Allow' && a.includes('*')) offenders.push(`${id}: ${a}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    },
  );

  it.each(stacks.map((s) => [s.stackName, s] as const))(
    '%s KMS key policies give kms:* only to the account root',
    (_n, stack) => {
      for (const [id, res] of resources(stack)) {
        if (res.Type !== 'AWS::KMS::Key') continue;
        for (const st of asArray(
          (res.Properties?.KeyPolicy as { Statement: Statement[] }).Statement,
        )) {
          const wild = asArray(st.Action).some((a) => a.includes('*'));
          if (!wild) continue;
          expect(JSON.stringify(st.Principal), id).toMatch(/:root/);
        }
      }
    },
  );
});

describe('data stores', () => {
  const platform = Template.fromStack(built.stacks.prod.platform);

  it('every bucket blocks public access, is versioned, encrypted and TLS-only', () => {
    const buckets = platform.findResources('AWS::S3::Bucket');
    expect(Object.keys(buckets)).toHaveLength(11); // T-936: mobile symbols
    for (const b of Object.values(buckets) as { Properties: Record<string, unknown> }[]) {
      expect(b.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(b.Properties.VersioningConfiguration).toEqual({ Status: 'Enabled' });
      expect(b.Properties.BucketEncryption).toBeDefined();
    }
    const policies = Object.values(platform.findResources('AWS::S3::BucketPolicy'));
    expect(policies).toHaveLength(11);
    for (const p of policies) expect(JSON.stringify(p)).toContain('"aws:SecureTransport":"false"');
  });

  it('data buckets use SSE-KMS with a customer key', () => {
    const kms = Object.values(platform.findResources('AWS::S3::Bucket')).filter((b) =>
      JSON.stringify(b).includes('aws:kms'),
    );
    expect(kms).toHaveLength(9);
  });

  it('traces expire after 30 days and practice audio after 1, including old versions', () => {
    platform.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: [
          {},
          {},
          {
            Id: 'expire-traces',
            ExpirationInDays: 30,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          },
        ],
      },
    });
    platform.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: [
          {},
          {},
          {
            Id: 'expire-practice-audio',
            ExpirationInDays: 1,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          },
        ],
      },
    });
  });

  it('export download copies expire in a day and no bucket is replicated or backed up (T-210)', () => {
    const rules = Object.values(platform.findResources('AWS::S3::Bucket')).flatMap(
      (b: { Properties?: { LifecycleConfiguration?: { Rules?: { Id?: string }[] } } }) =>
        b.Properties?.LifecycleConfiguration?.Rules ?? [],
    );
    const exportRules = rules.filter((r) => r.Id === 'expire-export-downloads');
    expect(exportRules).toEqual([
      {
        Id: 'expire-export-downloads',
        Prefix: 'exports-tmp/',
        ExpirationInDays: 1,
        NoncurrentVersionExpiration: { NoncurrentDays: 1 },
        Status: 'Enabled',
      },
    ]);
    // Plaintext copies must never land where deletion cannot reach them.
    for (const b of Object.values(platform.findResources('AWS::S3::Bucket')))
      expect(JSON.stringify(b)).not.toContain('ReplicationConfiguration');
    expect(Object.keys(platform.findResources('AWS::Backup::BackupSelection'))).toHaveLength(0);
  });

  it('Postgres 16 is private, encrypted, TLS-only, backed up and protected', () => {
    platform.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      EngineVersion: '16',
      StorageEncrypted: true,
      PubliclyAccessible: false,
      MultiAZ: true,
      DeletionProtection: true,
      BackupRetentionPeriod: 30,
      EnableIAMDatabaseAuthentication: true,
    });
    platform.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: { 'rds.force_ssl': '1' },
    });
    platform.hasResourceProperties('AWS::SecretsManager::RotationSchedule', {
      RotationRules: { ScheduleExpression: 'rate(30 days)' },
    });
  });

  it('Postgres only accepts connections from the app security groups', () => {
    const ingress = Object.values(platform.findResources('AWS::EC2::SecurityGroupIngress')).filter(
      (r) => (r as { Properties: Rule }).Properties.FromPort === 5432,
    );
    expect(ingress.length).toBeGreaterThanOrEqual(2);
    for (const r of ingress) {
      const p = (r as { Properties: Rule & { SourceSecurityGroupId?: unknown } }).Properties;
      expect(p.CidrIp).toBeUndefined();
      expect(p.SourceSecurityGroupId).toBeDefined();
    }
  });

  it('every KMS key rotates, except the asymmetric token signing key, which KMS cannot rotate', () => {
    const all = Object.values(platform.findResources('AWS::KMS::Key')) as {
      Properties: { EnableKeyRotation?: boolean; KeyUsage?: string };
    }[];
    const signing = all.filter((k) => k.Properties.KeyUsage === 'SIGN_VERIFY');
    expect(signing).toHaveLength(TOKEN_SIGNING.published.length); // T-890: rotated by hand
    const keys = all.filter((k) => !signing.includes(k));
    // break-glass, cache (T-709), notify (T-717), import (T-203), audit export (CO-20) and shared copies (T-969)
    expect(keys).toHaveLength(11);
    for (const k of keys) expect(k.Properties.EnableKeyRotation).toBe(true);
  });
});

describe('T-005 security acceptance', () => {
  const prod = Template.fromStack(built.stacks.prod.platform);
  const dev = Template.fromStack(built.stacks.dev.platform);
  type Doc = {
    Statement: (Statement & {
      Condition?: Record<string, Record<string, unknown>>;
      Sid?: string;
      Resource?: unknown;
    })[];
  };
  /** Every statement of a task role: past 10,240 characters CDK moves the rest to managed policies. */
  const policyOf = (t: Template, rolePrefix: string): Doc['Statement'] => {
    const of = (type: string, part: string): Doc['Statement'][] =>
      Object.entries(t.findResources(type))
        .filter(([id]) => id.startsWith(`Compute${rolePrefix}TaskRole${part}Policy`))
        .map(
          ([, p]) =>
            (p as { Properties: { PolicyDocument: Doc } }).Properties.PolicyDocument.Statement,
        );
    const inline = of('AWS::IAM::Policy', 'Default');
    expect(inline).toHaveLength(1);
    return [...inline, ...of('AWS::IAM::ManagedPolicy', 'Overflow')].flat();
  };

  it('S4: a multi-region, validated, encrypted trail writes to an Object Lock bucket', () => {
    prod.hasResourceProperties('AWS::CloudTrail::Trail', {
      IsMultiRegionTrail: true,
      EnableLogFileValidation: true,
      IncludeGlobalServiceEvents: true,
      KMSKeyId: Match.anyValue(),
      EventSelectors: Match.arrayWith([{ IncludeManagementEvents: true, ReadWriteType: 'All' }]),
    });
    const locked = Object.entries(prod.findResources('AWS::S3::Bucket'))
      .filter(
        ([id, b]) =>
          !id.startsWith('StorageDeletionLedger') &&
          !id.startsWith('StorageAuditExport') &&
          (b as { Properties: { ObjectLockEnabled?: boolean } }).Properties.ObjectLockEnabled ===
            true,
      )
      .map(([, b]) => b);
    expect(locked).toHaveLength(2);
    for (const b of locked) {
      expect(
        (b as { Properties: { ObjectLockConfiguration: unknown } }).Properties
          .ObjectLockConfiguration,
      ).toEqual({
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 365 } },
      });
    }
    dev.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockConfiguration: { Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 30 } } },
    });
  });

  it('CO-20: the audit export is locked as long as the table, put-only for workers, verified by an MFA role', () => {
    const buckets = Object.entries(prod.findResources('AWS::S3::Bucket')).filter(([id]) =>
      id.startsWith('StorageAuditExport'),
    );
    expect(buckets).toHaveLength(1);
    const props = (buckets[0]?.[1] as { Properties: Record<string, unknown> }).Properties;
    // Compliance in prod, governance elsewhere; the lock is the length of audit_events retention.
    expect(props['ObjectLockConfiguration']).toEqual({
      ObjectLockEnabled: 'Enabled',
      Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: RETENTION.auditExportDays } },
    });
    expect(RETENTION.auditExportDays).toBeGreaterThanOrEqual(3 * 365);
    dev.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockConfiguration: {
        Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: RETENTION.auditExportDays } },
      },
    });
    // Its own key, not the shared objects key.
    const encryption = JSON.stringify(props['BucketEncryption']);
    expect(encryption).toContain('KeysAuditExport');
    expect(encryption).not.toContain('KeysObjects');

    // The bucket policy denies retention changes to everyone, writes outside the two prefixes,
    // and writes that are not SSE-KMS under the audit key.
    const policy = Object.entries(prod.findResources('AWS::S3::BucketPolicy')).find(([id]) =>
      id.startsWith('StorageAuditExportPolicy'),
    );
    const statements = (
      policy?.[1] as { Properties: { PolicyDocument: Doc } }
    ).Properties.PolicyDocument.Statement.filter((st) => st.Effect === 'Deny');
    const deny = (sid: string) => statements.find((st) => st.Sid === sid);
    expect(asArray(deny('DenyBypassRetention')?.Action).sort()).toEqual([
      's3:BypassGovernanceRetention',
      's3:PutObjectLegalHold',
      's3:PutObjectRetention',
    ]);
    expect(deny('DenyBypassRetention')?.Principal).toEqual({ AWS: '*' });
    const outside = JSON.stringify(deny('DenyWritesOutsideExportPrefixes'));
    expect(outside).toContain('NotResource');
    expect(outside).toContain('/audit/*');
    expect(outside).toContain('/staff-audit/*');
    expect(JSON.stringify(deny('DenyPutWithoutAuditKey'))).toContain('aws:kms');
    expect(JSON.stringify(deny('DenyPutWithOtherKey'))).toContain('KeysAuditExport');

    // Workers: put under two prefixes, generate data keys through S3 only; nothing else on the
    // bucket or the key (no get, list, delete, retention, Decrypt).
    const workers = policyOf(prod, 'Workers').filter((st) =>
      /AuditExport/.test(JSON.stringify(st)),
    );
    const byAction: Record<string, string[]> = Object.fromEntries(
      workers.map((st): [string, string[]] => [String(st.Sid), asArray(st.Action).sort()]),
    );
    expect(byAction).toEqual({
      AuditExportPut: ['s3:PutObject'],
      AuditExportKeyUse: ['kms:Encrypt', 'kms:GenerateDataKey'],
    });
    const key = workers.find((st) => st.Sid === 'AuditExportKeyUse');
    expect(key?.Condition?.['StringEquals']).toEqual({
      'kms:ViaService': 's3.us-east-1.amazonaws.com',
    });
    for (const role of ['Api', 'PrivacyWorkers'])
      expect(
        policyOf(prod, role).some((st) => /AuditExport/.test(JSON.stringify(st))),
        role,
      ).toBe(false);

    // The verifier: MFA, list, read and decrypt through S3 for this bucket only; never write.
    const verifier = Object.entries(prod.findResources('AWS::IAM::Policy')).filter(([id]) =>
      id.startsWith('StorageAuditVerifierRoleDefaultPolicy'),
    );
    expect(verifier).toHaveLength(1);
    const verActions = (
      verifier[0]?.[1] as { Properties: { PolicyDocument: Doc } }
    ).Properties.PolicyDocument.Statement.flatMap((st) => asArray(st.Action)).sort();
    expect(verActions).toEqual([
      'kms:Decrypt',
      's3:GetObject',
      's3:GetObjectVersion',
      's3:ListBucket',
      's3:ListBucketVersions',
    ]);
    prod.hasResourceProperties('AWS::IAM::Role', {
      Description: Match.stringLikeRegexp('Audit export verification'),
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({ Condition: { Bool: { 'aws:MultiFactorAuthPresent': 'true' } } }),
        ],
      },
    });
  });

  it('CO-20: the audit key pages on a worker Decrypt and on a verifier write', () => {
    const filterOf = (name: string): string => {
      const hits = Object.values(prod.findResources('AWS::Logs::MetricFilter')).filter((f) =>
        JSON.stringify(f).includes(name),
      );
      expect(hits).toHaveLength(1);
      return JSON.stringify(hits[0]);
    };
    const writer = filterOf('AuditExportKeyOtherWriter');
    const reader = filterOf('AuditExportKeyOtherReader');
    // Writes: only GenerateDataKey and Encrypt count, and only the workers are excused.
    expect(writer).toContain('GenerateDataKey');
    expect(writer).toContain('Encrypt');
    expect(writer).not.toContain('Decrypt');
    expect(writer).toContain('Workers');
    expect(writer).not.toContain('AuditVerifier');
    // Reads: only Decrypt counts, and only the verifier is excused (the workers are not).
    expect(reader).toContain('Decrypt');
    expect(reader).not.toContain('GenerateDataKey');
    expect(reader).toContain('AuditVerifier');
    expect(reader).not.toContain('Workers');
    for (const f of [writer, reader]) {
      expect(f.match(/sessionIssuer\.arn\s*!=/g)).toHaveLength(1);
      // Identities with no session issuer (IAM users, root) still count.
      expect(f).toMatch(/userIdentity\.type\s*!=\s*\\"AssumedRole\\"/);
    }
    for (const name of ['AuditExportKeyOtherWriter', 'AuditExportKeyOtherReader'])
      prod.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `autopilot-prod-${name}`,
        AlarmActions: Match.anyValue(),
      });
  });

  it('T-210: the deletion ledger is locked past any backup; workers put, the operator reads', () => {
    const ledger = Object.entries(prod.findResources('AWS::S3::Bucket')).filter(([id]) =>
      id.startsWith('StorageDeletionLedger'),
    );
    expect(ledger).toHaveLength(1);
    const props = (ledger[0]?.[1] as { Properties: Record<string, unknown> }).Properties;
    expect(props['ObjectLockConfiguration']).toEqual({
      ObjectLockEnabled: 'Enabled',
      Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: RETENTION.deletionLedgerDays } },
    });
    // RDS keeps automated backups for at most 35 days; the lock must outlive them.
    expect(RETENTION.deletionLedgerDays).toBeGreaterThan(35);

    const privacy = policyOf(prod, 'PrivacyWorkers').filter((st) =>
      JSON.stringify((st as { Resource?: unknown }).Resource).includes('StorageDeletionLedger'),
    );
    const ledgerActions = privacy.flatMap((st) => asArray(st.Action));
    expect(ledgerActions).toEqual(['s3:PutObject']);
    for (const role of ['Api', 'Workers'])
      expect(
        policyOf(prod, role).some((st) => JSON.stringify(st).includes('DeletionLedger')),
        role,
      ).toBe(false);

    const operator = Object.entries(prod.findResources('AWS::IAM::Policy')).filter(([id]) =>
      id.startsWith('StorageRestoreOperatorRoleDefaultPolicy'),
    );
    expect(operator).toHaveLength(1);
    const opStatements = (operator[0]?.[1] as { Properties: { PolicyDocument: Doc } }).Properties
      .PolicyDocument.Statement;
    const isGuest = (st: (typeof opStatements)[number]) => (st.Sid ?? '').startsWith('GuestFiles');
    const opActions = opStatements
      .filter((st) => !isGuest(st))
      .flatMap((st) => asArray(st.Action))
      .sort();
    expect(opActions).toEqual(['kms:Decrypt', 's3:GetObject', 's3:ListBucket']);
    // T-863 AC 5: the same command drops visitors' files, under guests/ only, and cannot read one.
    expectGuestFilesOnly(opStatements.filter(isGuest));
    prod.hasResourceProperties('AWS::IAM::Role', {
      Description: Match.stringLikeRegexp('deletion ledger'),
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({ Condition: { Bool: { 'aws:MultiFactorAuthPresent': 'true' } } }),
        ],
      },
    });
  });

  it('T-969: the sweep of shared copies deletes under shared/ only, and no other service may', () => {
    const shared = (role: string) =>
      policyOf(prod, role).filter((st) => JSON.stringify(st).includes('shared/'));
    const found = shared('PrivacyWorkers');
    expect(found.map((st) => asArray(st.Action))).toEqual([
      ['s3:DeleteObject', 's3:DeleteObjectVersion'],
      ['s3:ListBucketVersions'],
    ]);
    expect(asArray(found[0]?.Resource as unknown[])).toHaveLength(1);
    expect(JSON.stringify(found[0]?.Resource)).toMatch(/StorageDocuments.*"\/shared\/\*"/);
    expect(found[1]?.Condition).toEqual({ StringLike: { 's3:prefix': 'shared/*' } });
    for (const role of ['Api', 'Workers']) expect(shared(role), role).toEqual([]);
  });

  it('T-863 AC 4: the visitor sweep deletes under guests/ only, and no other service may', () => {
    const guest = (role: string) =>
      policyOf(prod, role).filter((st) => JSON.stringify(st).includes('guests/'));
    expectGuestFilesOnly(guest('PrivacyWorkers'));
    for (const role of ['Api', 'Workers']) expect(guest(role), role).toEqual([]);
  });

  it.each(['Api', 'Workers', 'PrivacyWorkers'])(
    'S4: %s task role is denied deleting or reconfiguring logs',
    (role) => {
      const deny = policyOf(prod, role).find((st) => st.Sid === 'DenyLogTampering');
      expect(deny?.Effect).toBe('Deny');
      expect(asArray(deny?.Action)).toEqual(
        expect.arrayContaining([
          's3:DeleteObject*',
          's3:PutBucket*',
          's3:PutLifecycleConfiguration',
          'logs:Delete*',
        ]),
      );
    },
  );

  it.each(['Api', 'Workers', 'PrivacyWorkers'])(
    'S2: %s uses the objects key only through S3, for its own buckets',
    (role) => {
      const kmsStatements = policyOf(prod, role).filter(
        (st) => st.Effect === 'Allow' && asArray(st.Action).some((a) => a.startsWith('kms:')),
      );
      for (const st of kmsStatements) {
        const c = st.Condition ?? {};
        const scoped =
          c.StringEquals?.['kms:ViaService'] !== undefined &&
          c.StringLike?.['kms:EncryptionContext:aws:s3:arn'] !== undefined;
        const perUser = c.Null?.['kms:EncryptionContext:user_id'] === 'false';
        // T-602: Transcribe writes its encrypted output with the caller's grant, workers only.
        const transcribe =
          role === 'Workers' &&
          st.Sid === 'TranscribeOutputKey' &&
          c.StringEquals?.['kms:ViaService'] === 'transcribe.us-east-1.amazonaws.com' &&
          JSON.stringify(st.Resource).includes('KeysObjects');
        // T-969: a new key for one copy an employer receives; the block 'T-969' below pins the rest.
        const sharedCopy =
          // The API too, for a person's own press of Send (part 4).
          ['PrivacyWorkers', 'Api'].includes(role) &&
          st.Sid === 'SharedCopyKeys' &&
          st.Action === 'kms:GenerateDataKey' &&
          c.Null?.['kms:EncryptionContext:org_id'] === 'false' &&
          c.Null['kms:EncryptionContext:copy_id'] === 'false' &&
          /^\{"Fn::GetAtt":\["KeysSharedCopies\w+","Arn"\]\}$/.test(JSON.stringify(st.Resource));
        // T-890: the asymmetric token signing key. It encrypts nothing, so there is no data behind it
        // and no encryption context; token-signing.test.ts pins who may use it and how.
        const tokenSigning =
          role === 'Api' &&
          ['kms:Sign', 'kms:GetPublicKey'].includes(st.Action as string) &&
          // Every key named must be a signing key; a rotation names two.
          asArray(st.Resource).every((r) =>
            /^\{"Fn::GetAtt":\["KeysTokenSigning\w+","Arn"\]\}$/.test(JSON.stringify(r)),
          );
        const named = transcribe || tokenSigning || sharedCopy;
        expect(scoped || perUser || named, JSON.stringify(st)).toBe(true);
      }
    },
  );

  it('T-508 / ADR-0026: each execution role injects only its own secrets', () => {
    const readable = (prefix: string): string[] => {
      const entries = Object.entries(prod.findResources('AWS::IAM::Policy')).filter(([id]) =>
        id.startsWith(`Compute${prefix}ExecutionRoleDefaultPolicy`),
      );
      expect(entries).toHaveLength(1);
      const doc = (entries[0]?.[1] as { Properties: { PolicyDocument: Doc } }).Properties
        .PolicyDocument;
      const st = doc.Statement.find((x) =>
        asArray(x.Action).includes('secretsmanager:GetSecretValue'),
      );
      const refs = JSON.stringify((st as { Resource?: unknown } | undefined)?.Resource ?? []);
      return APP_SECRET_NAMES.filter((n) =>
        refs.includes(`Secrets${n.replace(/[^A-Za-z0-9]/g, '')}`),
      ).sort();
    };
    for (const [service, prefix] of [
      ['api', 'Api'],
      ['workers', 'Workers'],
      ['privacyWorkers', 'PrivacyWorkers'],
      ['web', 'Web'],
    ] as const) {
      expect(readable(prefix)).toEqual([...SECRETS_BY_SERVICE[service]].sort());
    }
    // The pinned table itself (ADR-0026, T-508 refinement).
    expect(SECRETS_BY_SERVICE.api).not.toContain('stripe-billing-hmac-key');
    expect(SECRETS_BY_SERVICE.privacyWorkers).not.toContain('stripe-webhook-secret');
    expect(SECRETS_BY_SERVICE.privacyWorkers).not.toContain('stripe-billing-hmac-key');
    expect(SECRETS_BY_SERVICE.workers).not.toContain('stripe-webhook-secret');
    expect(SECRETS_BY_SERVICE.api).not.toContain('anthropic-api-key');
    expect(
      Object.keys(prod.findResources('AWS::IAM::Role')).some((id) =>
        id.startsWith('ComputeExecutionRole'),
      ),
    ).toBe(false);
  });

  it('G11: the general workers role holds no data key statement', () => {
    expect(JSON.stringify(policyOf(prod, 'Workers'))).not.toMatch(/KeysData/);
    expect(JSON.stringify(policyOf(prod, 'Workers'))).not.toMatch(/EnvelopeKeys/);
  });

  it('S2: the data (envelope) key needs a user_id context; privacy workers may only unwrap DEKs (ADR-0024, ADR-0026)', () => {
    const dataKeyRef = /KeysData/;
    const envelope = policyOf(prod, 'Api').find((st) => st.Sid === 'EnvelopeKeysPerUser');
    expect(envelope?.Condition).toEqual({ Null: { 'kms:EncryptionContext:user_id': 'false' } });
    const onDataKey = policyOf(prod, 'PrivacyWorkers').filter((st) =>
      JSON.stringify(st).match(dataKeyRef),
    );
    expect(onDataKey).toHaveLength(1);
    expect(onDataKey[0]?.Sid).toBe('EnvelopeKeysUnwrapOnly');
    expect(onDataKey[0]?.Action).toBe('kms:Decrypt');
    expect(onDataKey[0]?.Condition).toEqual({
      Null: { 'kms:EncryptionContext:user_id': 'false' },
      StringEquals: { 'kms:EncryptionContext:purpose': 'user_dek' },
    });
  });

  it('T-510: no application role can reach the compliance bucket', () => {
    for (const role of ['Api', 'Workers', 'PrivacyWorkers'])
      expect(JSON.stringify(policyOf(prod, role)), role).not.toMatch(/StorageCompliance/);
  });

  it('T-510 7a: a CloudTrail metric filter pages on user-DEK unwraps by the privacy workers role', () => {
    const filters = Object.values(prod.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('PrivacyWorkersDekUnwrap'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    for (const needle of [
      'kms.amazonaws.com',
      'Decrypt',
      'sessionIssuer.arn',
      'PrivacyWorkersTaskRole',
      'KeysData',
    ])
      expect(pattern).toContain(needle);
    prod.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'PrivacyWorkersDekUnwrap',
      Namespace: 'Autopilot/Security',
      Period: 3600,
      Threshold: 200,
      AlarmActions: Match.anyValue(),
    });
    prod.hasResourceProperties('AWS::CloudTrail::Trail', {
      CloudWatchLogsLogGroupArn: Match.anyValue(),
      CloudWatchLogsRoleArn: Match.anyValue(),
    });
  });

  it('T-510 7a: any data-key Decrypt by the general workers pages at once (watchdog on #156)', () => {
    const filters = Object.values(prod.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('"WorkersDekUnwrap"'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('ComputeWorkersTaskRole');
    expect(pattern).toContain('KeysData');
    prod.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'WorkersDekUnwrap',
      Threshold: 1,
      AlarmActions: Match.anyValue(),
    });
  });

  it('T-510 7a: denied Decrypt calls from any role page as probes', () => {
    const filters = Object.values(prod.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('DataKeyDecryptDenied'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('AccessDenied');
    // No resource term: CloudTrail can omit resources[] on IAM denials (watchdog on #161).
    expect(pattern).not.toContain('resources[0]');
    expect(pattern).not.toContain('sessionIssuer');
    prod.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'DataKeyDecryptDenied',
      Period: 3600,
      AlarmActions: Match.anyValue(),
    });
  });

  it('T-210 / T-602: workers delete documents only under named prefixes, never the whole bucket', () => {
    const deletesOn = (role: string, bucket: string): string[] =>
      policyOf(prod, role)
        .filter((st) => st.Effect === 'Allow' && asArray(st.Action).includes('s3:DeleteObject'))
        .flatMap((st) => asArray(st.Resource as unknown[] | undefined))
        .map((r) => JSON.stringify(r))
        .filter((r) => r.includes(bucket));
    const suffix = (r: string): string => (/"(\/[^"]*)"\]\]\}$/u.exec(r) ?? [])[1] ?? r;
    expect(deletesOn('Workers', 'Documents').map(suffix).sort()).toEqual([
      '/stt/*',
      '/users/*/audio/*',
    ]);
    // Account deletion (T-701) erases the user prefixes; export cleanup and the sweeper their own.
    expect([...new Set(deletesOn('PrivacyWorkers', 'Documents').map(suffix))].sort()).toEqual([
      '/audio/*',
      '/exports-tmp/*',
      '/exports/*',
      '/guests/*', // T-863, pinned by its own test above
      '/review/users/*',
      '/shared/*', // T-969, pinned by its own test above
      '/stt/*',
      '/traces/*',
      '/users/*',
      '/users/*/audio/*',
    ]);
  });

  it('T-701: account deletion lists versions only under the user prefixes of the user buckets', () => {
    const list = policyOf(prod, 'PrivacyWorkers').find(
      (st) => st.Sid === 'AccountDeletionListVersions',
    );
    expect(asArray(list?.Action)).toEqual(['s3:ListBucketVersions']);
    expect(list?.Condition?.StringLike?.['s3:prefix']).toEqual([
      'users/*',
      'exports/*',
      'exports-tmp/*',
      'traces/*',
      'audio/*',
      'review/users/*',
    ]);
    const buckets = JSON.stringify(list?.Resource);
    for (const b of ['StorageDocuments', 'StorageQuarantine', 'StorageTraces'])
      expect(buckets).toContain(b);
    expect(JSON.stringify(policyOf(prod, 'Workers'))).not.toContain('AccountDeletion');
    const erase = policyOf(prod, 'PrivacyWorkers').find(
      (st) => st.Sid === 'AccountDeletionObjects',
    );
    const resources = asArray(erase?.Resource as unknown[] | undefined).map((r) =>
      JSON.stringify(r),
    );
    expect(resources).toHaveLength(18);
    for (const r of resources)
      expect(r).toMatch(/\/(users|review\/users|exports|exports-tmp|traces|audio)\/\*"\]\]\}$/u);
  });

  it('T-701: account deletion prefixes match the worker, and no user-object bucket is locked', () => {
    // A prefix on one side only would leave user data behind (watchdog on #258).
    const src = readFileSync(
      fileURLToPath(new URL('../../apps/workers/src/privacy/deletion.ts', import.meta.url)),
      'utf8',
    );
    const block = /USER_OBJECT_PREFIXES = \[([^\]]*)\]/u.exec(src)?.[1] ?? '';
    const worker = [...block.matchAll(/'([a-z/-]+)\/\{id\}\/'/gu)].map((m) => `${m[1] ?? ''}/`);
    expect(worker).toEqual([...USER_OBJECT_PREFIXES]);
    // A locked version cannot be deleted: the deletion step would retry forever.
    for (const [id, b] of Object.entries(prod.findResources('AWS::S3::Bucket')))
      if (/^Storage(Documents|Quarantine|Traces)/u.test(id))
        expect(
          (b as { Properties: { ObjectLockEnabled?: boolean } }).Properties.ObjectLockEnabled,
          id,
        ).toBeUndefined();
  });

  it('T-602: Transcribe start is pinned to the clean bucket, stt/ and the objects key; jobs are stt-*', () => {
    const workers = policyOf(prod, 'Workers');
    const start = workers.filter((st) =>
      asArray(st.Action).includes('transcribe:StartTranscriptionJob'),
    );
    expect(start).toHaveLength(1);
    const c = start[0]?.Condition ?? {};
    expect(JSON.stringify(c.StringEquals?.['transcribe:OutputBucketName'])).toMatch(
      /StorageDocuments/u,
    );
    expect(JSON.stringify(c.StringEquals?.['transcribe:OutputEncryptionKMSKeyId'])).toMatch(
      /KeysObjects/u,
    );
    expect(c.StringLike?.['transcribe:OutputKey']).toBe('stt/*');
    const jobs = workers.find((st) => st.Sid === 'TranscribeOwnJobs');
    expect(asArray(jobs?.Action).sort()).toEqual([
      'transcribe:DeleteTranscriptionJob',
      'transcribe:GetTranscriptionJob',
    ]);
    expect(JSON.stringify(jobs?.Resource)).toMatch(/:transcription-job\/stt-\*"/u);
    // No other role may run Transcribe, and nobody may pass a data-access role to it.
    for (const role of ['Api', 'PrivacyWorkers'])
      expect(JSON.stringify(policyOf(prod, role))).not.toMatch(/transcribe:/u);
    for (const role of ['Api', 'Workers', 'PrivacyWorkers'])
      expect(JSON.stringify(policyOf(prod, role))).not.toMatch(/iam:PassRole/u);
  });

  it('T-602: the API tags only practice audio; purges list versions only under the audio and stt/ prefixes', () => {
    const tag = policyOf(prod, 'Api').find((st) => st.Sid === 'PracticeAudioTag');
    expect(asArray(tag?.Action)).toEqual(['s3:PutObjectTagging']);
    const tagged = asArray(tag?.Resource as unknown[] | undefined).map((r) => JSON.stringify(r));
    expect(tagged).toHaveLength(2);
    for (const r of tagged)
      expect(r).toMatch(/(StorageQuarantine|StorageDocuments).*\/users\/\*\/audio\/\*"/u);
    for (const [role, sid] of [
      ['Workers', 'PracticeAudioListVersions'],
      ['PrivacyWorkers', 'AudioSweepListVersions'],
    ] as const) {
      const list = policyOf(prod, role).find((st) => st.Sid === sid);
      expect(asArray(list?.Action)).toEqual(['s3:ListBucketVersions']);
      expect(list?.Condition).toEqual({
        StringLike: { 's3:prefix': ['users/*/audio/*', 'stt/*'] },
      });
    }
    for (const role of ['Api', 'Workers', 'PrivacyWorkers'])
      expect(JSON.stringify(policyOf(prod, role))).not.toMatch(/"s3:ListBucket"/u);
    expect(JSON.stringify(policyOf(prod, 'Api'))).not.toMatch(/s3:ListBucketVersions/u);
  });

  it('T-602: audio purges may delete every version, only under the audio and stt/ prefixes', () => {
    for (const role of ['Workers', 'PrivacyWorkers']) {
      // Account deletion's own statement is pinned by the T-701 test above.
      const versioned = policyOf(prod, role).filter(
        (st) =>
          asArray(st.Action).includes('s3:DeleteObjectVersion') &&
          st.Sid !== 'AccountDeletionObjects' &&
          st.Sid !== 'GuestFilesDelete' && // T-863, pinned by its own test above
          st.Sid !== 'SharedFilesDelete' && // T-969, pinned by its own test above
          st.Sid !== 'ScanQuarantineVersions', // T-716, pinned by its own test below
      );
      expect(versioned).toHaveLength(1);
      const res = asArray(versioned[0]?.Resource as unknown[] | undefined).map((r) =>
        JSON.stringify(r),
      );
      expect(res).toHaveLength(3);
      for (const r of res) expect(r).toMatch(/\/(users\/\*\/audio\/\*|stt\/\*)"\]\]\}$/u);
    }
    expect(JSON.stringify(policyOf(prod, 'Api'))).not.toMatch(/DeleteObjectVersion/u);
  });

  it('T-602: only the privacy workers run the AI opt-out check', () => {
    for (const role of ['Api', 'Workers'])
      expect(JSON.stringify(policyOf(prod, role))).not.toMatch(/organizations:/u);
    expect(JSON.stringify(policyOf(prod, 'PrivacyWorkers'))).toMatch(
      /organizations:DescribeEffectivePolicy/u,
    );
  });

  it('T-512 CO-15: only the privacy workers read the database audit log and invoke the review function', () => {
    const read = policyOf(prod, 'PrivacyWorkers').find((st) => st.Sid === 'ReadDatabaseAuditLog');
    expect(asArray(read?.Action).sort()).toEqual([
      'logs:DescribeLogStreams',
      'logs:FilterLogEvents',
    ]);
    expect(JSON.stringify(read?.Resource)).toMatch(
      /log-group:\/aws\/rds\/instance\/.*\/postgresql:\*/u,
    );
    const invoke = policyOf(prod, 'PrivacyWorkers').find(
      (st) => st.Sid === 'InvokeBreakglassReviewer',
    );
    expect(asArray(invoke?.Action)).toEqual(['lambda:InvokeFunction']);
    expect(JSON.stringify(invoke?.Resource)).toContain('BreakglassReviewer');
    expect(JSON.stringify(invoke?.Resource)).not.toContain('BreakglassBroker');
    for (const role of ['Api', 'Workers'])
      expect(JSON.stringify(policyOf(prod, role)), role).not.toMatch(
        /ReadDatabaseAuditLog|InvokeBreakglass/u,
      );
  });

  it('T-716: workers scan and move uploads; the API cannot delete from quarantine or read review/', () => {
    const quarantine = (r: unknown): boolean => /StorageQuarantine/u.test(JSON.stringify(r));
    const grants = (role: string): { action: string; resource: string }[] =>
      policyOf(prod, role)
        .filter((st) => st.Effect === 'Allow')
        .flatMap((st) =>
          asArray(st.Action).flatMap((action) =>
            asArray(st.Resource as unknown[] | undefined)
              .filter(quarantine)
              .map((r) => ({ action, resource: JSON.stringify(r) })),
          ),
        );
    const w = grants('Workers');
    const on = (list: typeof w, action: string): string[] =>
      list.filter((g) => g.action === action).map((g) => g.resource);
    for (const a of ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObjectVersion'])
      expect(
        on(w, a).some((r) => /\/users\/\*"/u.test(r)),
        a,
      ).toBe(true);
    expect(on(w, 's3:PutObject').every((r) => /\/review\/\*"/u.test(r))).toBe(true);
    expect(on(w, 's3:PutObject').length).toBeGreaterThan(0);
    // Workers never reach review/ except to write into it, and never delete a current object blindly.
    for (const a of ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObjectVersion'])
      expect(
        on(w, a).some((r) => /\/review\//u.test(r)),
        a,
      ).toBe(false);
    // The only plain DeleteObject on quarantine is the T-602 audio purge.
    for (const r of on(w, 's3:DeleteObject')) expect(r).toMatch(/\/users\/\*\/audio\/\*"/u);
    const list = policyOf(prod, 'Workers').find((st) => st.Sid === 'ScanListVersions');
    expect(asArray(list?.Action)).toEqual(['s3:ListBucketVersions']);
    expect(list?.Condition).toEqual({ StringLike: { 's3:prefix': ['users/*'] } });
    const tag = policyOf(prod, 'Workers').find((st) => st.Sid === 'CleanCopyTag');
    expect(asArray(tag?.Action)).toEqual(['s3:PutObjectTagging']);
    expect(JSON.stringify(tag?.Resource)).toMatch(/StorageDocuments.*\/users\/\*"/u);
    const kms = policyOf(prod, 'Workers').filter((st) =>
      asArray(st.Action).includes('kms:GenerateDataKey'),
    );
    expect(JSON.stringify(kms)).toMatch(/StorageQuarantine/u);

    const a = grants('Api');
    expect(on(a, 's3:DeleteObject')).toEqual([]);
    expect(on(a, 's3:DeleteObjectVersion')).toEqual([]);
    for (const act of new Set(a.map((g) => g.action)))
      expect(
        on(a, act).some((r) => /\/review\//u.test(r)),
        act,
      ).toBe(false);
    expect(on(a, 's3:PutObject').length).toBeGreaterThan(0);
    expect(on(a, 's3:GetObject').length).toBeGreaterThan(0);
  });

  it('T-716: quarantine uploads expire in 2 days and the review prefix in 90', () => {
    const found = Object.entries(prod.findResources('AWS::S3::Bucket')).filter(([id]) =>
      id.startsWith('StorageQuarantine'),
    );
    const rules = (
      found[0]?.[1] as { Properties: { LifecycleConfiguration: { Rules: unknown[] } } }
    ).Properties.LifecycleConfiguration.Rules;
    expect(rules).toContainEqual({
      Id: 'expire-unscanned-uploads',
      Status: 'Enabled',
      Prefix: 'users/',
      ExpirationInDays: 2,
      NoncurrentVersionExpiration: { NoncurrentDays: 2 },
    });
    expect(rules).toContainEqual({
      Id: 'expire-review-copies',
      Status: 'Enabled',
      Prefix: 'review/',
      ExpirationInDays: 90,
      NoncurrentVersionExpiration: { NoncurrentDays: 14 },
    });
  });

  it('T-602: practice audio and Transcribe output expire within a day on both T-109 buckets', () => {
    const rulesOf = (prefix: string): Record<string, unknown>[] => {
      const found = Object.entries(prod.findResources('AWS::S3::Bucket')).filter(([id]) =>
        id.startsWith(prefix),
      );
      expect(found).toHaveLength(1);
      return (
        found[0]?.[1] as {
          Properties: { LifecycleConfiguration: { Rules: Record<string, unknown>[] } };
        }
      ).Properties.LifecycleConfiguration.Rules;
    };
    const tagRule = {
      Id: 'expire-practice-audio-24h',
      Status: 'Enabled',
      TagFilters: [{ Key: 'retention', Value: '24h' }],
      ExpirationInDays: 1,
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    };
    expect(rulesOf('StorageQuarantine')).toContainEqual(tagRule);
    expect(rulesOf('StorageDocuments')).toContainEqual(tagRule);
    expect(rulesOf('StorageDocuments')).toContainEqual({
      Id: 'expire-transcribe-output',
      Status: 'Enabled',
      Prefix: 'stt/',
      ExpirationInDays: 1,
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    });
  });
});

describe('edge and cost', () => {
  const platform = Template.fromStack(built.stacks.dev.platform);

  it('has no plain-HTTP listener and a WAF on the load balancer', () => {
    for (const l of Object.values(
      platform.findResources('AWS::ElasticLoadBalancingV2::Listener'),
    )) {
      expect((l as { Properties: { Protocol: string } }).Properties.Protocol).toBe('HTTPS');
    }
    platform.resourceCountIs('AWS::WAFv2::WebACLAssociation', 1);
    platform.hasResourceProperties('AWS::WAFv2::WebACL', { Scope: 'REGIONAL' });
  });

  it('every HTTPS listener negotiates only TLS 1.2 and 1.3 with the modern cipher policy', () => {
    const listeners = Object.values(
      platform.findResources('AWS::ElasticLoadBalancingV2::Listener'),
    );
    expect(listeners.length).toBeGreaterThan(0);
    for (const l of listeners) {
      expect((l as { Properties: { SslPolicy?: string } }).Properties.SslPolicy).toBe(
        'ELBSecurityPolicy-TLS13-1-2-2021-06',
      );
    }
  });

  it('the load balancer rejects ambiguous requests and invalid headers (ASVS V4.2.1)', () => {
    const albs = Object.values(platform.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'));
    expect(albs).toHaveLength(1);
    for (const attr of [
      { Key: 'routing.http.desync_mitigation_mode', Value: 'strictest' },
      { Key: 'routing.http.drop_invalid_header_fields.enabled', Value: 'true' },
    ])
      platform.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
        LoadBalancerAttributes: Match.arrayWith([attr]),
      });
  });

  it('has a monthly budget with alarms', () => {
    platform.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetType: 'COST', TimeUnit: 'MONTHLY' },
    });
  });
});

describe('AC1: CI deploys through GitHub OIDC with no long-lived keys', () => {
  it.each(['dev', 'prod'] as const)(
    '%s deploy role trusts only this repo and environment',
    (env) => {
      const ci = Template.fromStack(built.stacks[env].ci);
      ci.resourceCountIs('AWS::IAM::OIDCProvider', 1);
      ci.hasResourceProperties('AWS::IAM::Role', {
        MaxSessionDuration: 3600,
        AssumeRolePolicyDocument: {
          Statement: [
            {
              Action: 'sts:AssumeRoleWithWebIdentity',
              Condition: {
                StringEquals: {
                  'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                  'token.actions.githubusercontent.com:sub': `repo:coleseph/autopilot:environment:${env}:ref:refs/heads/main`,
                },
              },
            },
          ],
        },
      });
    },
  );

  it('no stack creates IAM users or access keys', () => {
    for (const s of stacks) {
      const t = Template.fromStack(s);
      t.resourceCountIs('AWS::IAM::User', 0);
      t.resourceCountIs('AWS::IAM::AccessKey', 0);
    }
  });
});

describe('config', () => {
  it('refuses non-US regions (ADR-0016)', () => {
    expect(() => loadConfig('dev', (k) => (k === 'devRegion' ? 'eu-west-1' : undefined))).toThrow(
      /US regions only/,
    );
  });
});

describe('T-112 observability', () => {
  it.each(
    stacks.filter((s) => s.stackName.endsWith('platform')).map((s) => [s.stackName, s] as const),
  )('%s alarms on every security alert, error rate, queue age and LLM burn', (_n, stack) => {
    const t = Template.fromStack(stack);
    const names = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(
      (r) => (r.Properties as { AlarmName: string }).AlarmName,
    );
    for (const id of [
      'authz-denial-spike',
      'rls-violation',
      'never-llm-guard-hit',
      'real-employer-guard-block',
      'llm-cap-ceiling-hit',
      'error-rate',
      'queue-stuck',
      'llm-budget-burn',
      'alb-5xx',
      'alb-target-5xx',
    ]) {
      expect(names.some((n) => n.endsWith(`-${id}`))).toBe(true);
    }
    t.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
    // The per-log-group filters live in a nested stack (500-resource cap).
    const nested = nestedStacks(stack).map((n) => Template.fromStack(n));
    expect(nested.length).toBeGreaterThan(0);
    expect(
      nested.some((n) =>
        Object.values(n.findResources('AWS::Logs::MetricFilter')).some((f) =>
          JSON.stringify(f).includes('authz.denied'),
        ),
      ),
    ).toBe(true);
  });
});

describe('T-112 follow-up: alarms can publish to the encrypted topic', () => {
  it.each(
    stacks.filter((s) => s.stackName.endsWith('platform')).map((s) => [s.stackName, s] as const),
  )('%s scopes the SNS and KMS grants to this account and its alarms', (_n, stack) => {
    const t = Template.fromStack(stack);
    const condition = {
      StringEquals: { 'aws:SourceAccount': Match.anyValue() },
      ArnLike: { 'aws:SourceArn': Match.stringLikeRegexp(':alarm:autopilot-(dev|prod)-\\*$') },
    };
    t.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Sid: 'AllowCloudWatchAlarmsPublish', Condition: condition }),
        ]),
      },
    });
    t.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AllowCloudWatchAlarmsToPublish',
            Principal: { Service: 'cloudwatch.amazonaws.com' },
            Action: ['kms:Decrypt', 'kms:GenerateDataKey'],
            Condition: condition,
          }),
        ]),
      },
    });
  });
});

describe('TM-INB-01: Gmail tokens use a dedicated key; the API can seal but never open them', () => {
  // With Gmail configured, so the gmail workers' role exists (CO-18).
  const platform = build({ ...TEST_CONTEXT, ...GMAIL_CONTEXT }).stacks.prod.platform;
  const policies = [...resources(platform)]
    .filter(([, r]) => r.Type === 'AWS::IAM::Policy')
    .map(([id, r]) => ({ id, statements: statementsOf(r.Properties ?? {}) }));
  const sid = (name: string) =>
    policies.flatMap((p) =>
      p.statements
        .filter((s) => (s as { Sid?: string }).Sid === name)
        .map((s) => ({ policy: p.id, statement: s })),
    );

  it('API role: kms:Encrypt only, bound to the gmail_connections token context', () => {
    const found = sid('GmailTokenSealOnly');
    expect(found).toHaveLength(1);
    expect(found[0]?.policy).toMatch(/Api/);
    expect(found[0]?.statement.Action).toBe('kms:Encrypt');
    expect(JSON.stringify(found[0]?.statement)).toContain('gmail_connections');
  });

  it('GmailWorkers role: kms:Decrypt on the same key and context (CO-18)', () => {
    const found = sid('GmailTokenOpen');
    expect(found).toHaveLength(1);
    expect(found[0]?.policy).toMatch(/^ComputeGmailWorkersTaskRole/);
    expect(found[0]?.statement.Action).toBe('kms:Decrypt');
    expect(JSON.stringify(found[0]?.statement)).toContain('gmail_connections');
  });

  it('CO-18: the general Workers role has no statement on the credentials key at all', () => {
    const keyId = [...resources(platform)].find(
      ([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('Credentials'),
    )?.[0];
    expect(keyId).toBeDefined();
    const general = policies.filter((p) => /^ComputeWorkersTaskRole/.test(p.id));
    expect(general).toHaveLength(1);
    const onKey = general.flatMap((p) =>
      p.statements.filter((st) => JSON.stringify(st).includes(keyId ?? '?')),
    );
    expect(onKey).toEqual([]);
  });

  it('CO-18: the GmailWorkers role holds only its login, the token open and the log-tamper deny', () => {
    const gmail = policies.filter((p) => /^ComputeGmailWorkersTaskRole/.test(p.id));
    expect(gmail).toHaveLength(1);
    const statements = gmail.flatMap((p) => p.statements) as {
      Sid?: string;
      Effect?: string;
      Action?: unknown;
      Resource?: unknown;
    }[];
    expect(statements.map((st) => st.Sid).sort()).toEqual([
      'DenyLogTampering',
      'GmailTokenOpen',
      'RdsIamAuth',
    ]);
    const allowed = statements
      .filter((st) => st.Effect !== 'Deny')
      .flatMap((st) => asArray(st.Action));
    expect(allowed.sort()).toEqual(['kms:Decrypt', 'rds-db:connect']);
    const login = statements.find((st) => st.Sid === 'RdsIamAuth');
    expect(JSON.stringify(login?.Resource)).toMatch(/\/autopilot_gmail_login"/);
  });

  it('no other statement can decrypt with the credentials key', () => {
    const keyIds = [...resources(platform)]
      .filter(([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('Credentials'))
      .map(([id]) => id);
    expect(keyIds).toHaveLength(1);
    const openers = policies.flatMap((p) =>
      p.statements
        .filter((s) => JSON.stringify(s).includes(keyIds[0] ?? '?'))
        .filter((s) => asArray(s.Action).some((a) => a === 'kms:Decrypt' || a === 'kms:*'))
        .map((s) => (s as { Sid?: string }).Sid ?? p.id),
    );
    expect(openers.sort()).toEqual(['GmailTokenOpen', 'GmailTokenRevokeOnDeletion']);
  });

  it('PrivacyWorkers role: kms:Decrypt with the token context, for the deletion revoke only', () => {
    const found = sid('GmailTokenRevokeOnDeletion');
    expect(found).toHaveLength(1);
    expect(found[0]?.policy).toMatch(/PrivacyWorkers/);
    expect(found[0]?.statement.Action).toBe('kms:Decrypt');
    expect(JSON.stringify(found[0]?.statement)).toContain('gmail_connections');
  });
});

describe('T-203: resume import staging keys (ADR-0026 amendment)', () => {
  const platform = built.stacks.prod.platform;
  const policies = [...resources(platform)]
    .filter(([, r]) => r.Type === 'AWS::IAM::Policy')
    .map(([id, r]) => ({ id, statements: statementsOf(r.Properties ?? {}) }));
  const keyIds = [...resources(platform)]
    .filter(([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('KeysImport'))
    .map(([id]) => id);
  const onImportKey = policies.flatMap((p) =>
    p.statements
      .filter((s) => JSON.stringify(s).includes(keyIds[0] ?? '?'))
      .map((s) => ({ policy: p.id, sid: (s as { Sid?: string }).Sid, statement: s })),
  );

  it('has its own key', () => {
    expect(keyIds).toHaveLength(1);
  });

  it('only the general workers mint staging keys, the API only opens them, both with the context', () => {
    expect(onImportKey.map((x) => x.sid).sort()).toEqual([
      'ImportStagingKeys',
      'ImportStagingOpen',
      'NoteKeyMintAndOpen',
      'NoteKeyOpen',
    ]);
    const workers = onImportKey.find((x) => x.sid === 'ImportStagingKeys');
    expect(workers?.policy).toMatch(/Workers/);
    expect(workers?.policy).not.toMatch(/PrivacyWorkers/);
    expect(asArray(workers?.statement.Action).sort()).toEqual([
      'kms:Decrypt',
      'kms:GenerateDataKey',
    ]);
    const api = onImportKey.find((x) => x.sid === 'ImportStagingOpen');
    expect(api?.policy).toMatch(/Api/);
    expect(api?.statement.Action).toBe('kms:Decrypt');
    for (const x of onImportKey.filter((y) => !/^NoteKey/.test(y.sid ?? ''))) {
      const text = JSON.stringify(x.statement);
      expect(text).toContain('"kms:EncryptionContext:purpose":"resume_import"');
      expect(text).toContain('kms:EncryptionContext:user_id');
      expect(text).toContain('kms:EncryptionContext:import_id');
    }
  });

  it('notes (T-741 D4): the API mints and opens, the worker only opens, purpose and keys pinned', () => {
    const api = onImportKey.find((x) => x.sid === 'NoteKeyMintAndOpen');
    expect(api?.policy).toMatch(/Api/);
    expect(asArray(api?.statement.Action).sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey']);
    const worker = onImportKey.find((x) => x.sid === 'NoteKeyOpen');
    expect(worker?.policy).toMatch(/Workers/);
    expect(worker?.policy).not.toMatch(/PrivacyWorkers/);
    expect(worker?.statement.Action).toBe('kms:Decrypt');
    for (const x of [api, worker]) {
      const text = JSON.stringify(x?.statement);
      expect(text).toContain('"kms:EncryptionContext:purpose":"experience_note"');
      expect(text).toContain('kms:EncryptionContext:user_id');
      expect(text).toContain('kms:EncryptionContext:note_id');
      expect(text).toContain('"kms:EncryptionContextKeys":["purpose","user_id","note_id"]');
      expect(text).not.toContain('resume_import');
    }
  });

  it('the general workers still hold nothing on the data key', () => {
    const dataKey = [...resources(platform)]
      .filter(([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('KeysData'))
      .map(([id]) => id)[0];
    const general = policies.filter((p) => /Workers/.test(p.id) && !/PrivacyWorkers/.test(p.id));
    for (const p of general) expect(JSON.stringify(p.statements)).not.toContain(dataKey ?? '?');
  });
});

describe('T-969: the key of the copies employers receive (ADR-0026 amendment)', () => {
  const platform = built.stacks.prod.platform;
  const keyIds = [...resources(platform)]
    .filter(([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('KeysSharedCopies'))
    .map(([id]) => id);
  const uses = [...resources(platform)]
    .filter(([, r]) => r.Type === 'AWS::IAM::Policy')
    .flatMap(([id, r]) => statementsOf(r.Properties ?? {}).map((statement) => ({ id, statement })))
    .filter((x) => JSON.stringify(x.statement).includes(keyIds[0] ?? '?'));

  it('is a key of its own that only the privacy workers and the API may use, and only to make a new data key', () => {
    expect(keyIds).toHaveLength(1);
    expect(uses.map((u) => u.id.replace(/TaskRole.*$/, '')).sort()).toEqual([
      'ComputeApi',
      'ComputePrivacyWorkers',
    ]);
    for (const { statement } of uses) {
      expect(statement.Action).toBe('kms:GenerateDataKey');
      const text = JSON.stringify(statement);
      expect(text).toContain('"kms:EncryptionContext:org_id":"false"');
      expect(text).toContain('"kms:EncryptionContext:copy_id":"false"');
    }
  });

  it('alarms on any use by a caller other than the privacy workers and the API', () => {
    const t = Template.fromStack(platform);
    const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('SharedCopiesKeyOtherCaller'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('Decrypt');
    expect(pattern).toContain('GenerateDataKey');
    expect(pattern.match(/sessionIssuer\.arn\s*!=/g)).toHaveLength(2);
    expect(pattern).toContain('ComputePrivacyWorkersTaskRole');
    expect(pattern).toContain('ComputeApiTaskRole');
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-SharedCopiesKeyOtherCaller',
      AlarmActions: Match.anyValue(),
    });
  });
});

describe('T-709: the shared Valkey store (ADR-0027)', () => {
  const t = Template.fromStack(built.stacks.prod.platform);
  type Props = Record<string, unknown>;
  const one = (type: string): Props => {
    const found = Object.values(t.findResources(type)) as { Properties: Props }[];
    expect(found).toHaveLength(1);
    return found[0]?.Properties ?? {};
  };

  it('the cache has its own KMS key, never the key that wraps user DEKs', () => {
    const caches = Object.values(t.findResources('AWS::ElastiCache::ServerlessCache')) as {
      Properties: { KmsKeyId: unknown };
    }[];
    expect(caches).toHaveLength(1);
    const keyRef = JSON.stringify(caches[0]?.Properties.KmsKeyId);
    expect(keyRef).toMatch(/KeysCache/);
    expect(keyRef).not.toMatch(/KeysData/);
  });

  it('is serverless Valkey 8 in the isolated subnets, on our KMS key, with no snapshots', () => {
    const c = one('AWS::ElastiCache::ServerlessCache');
    expect(c).toMatchObject({
      Engine: 'valkey',
      MajorEngineVersion: '8',
      ServerlessCacheName: 'autopilot-prod-kv',
      SnapshotRetentionLimit: 0,
    });
    expect(JSON.stringify(c.KmsKeyId)).toMatch(/KeysCache/);
    // The isolated "data" subnets, the same tier as Postgres.
    expect(JSON.stringify(c.SubnetIds)).toMatch(/NetworkVpcdataSubnet/);
    expect(c.UserGroupId).toBeDefined();
  });

  it('only IAM users get in: default is off; the API user runs only KvStore commands on ap: keys', () => {
    const users = (
      Object.values(t.findResources('AWS::ElastiCache::User')) as { Properties: Props }[]
    ).map((u) => u.Properties);
    expect(users).toHaveLength(3);
    const def = users.find((u) => u.UserName === 'default');
    expect(def?.AccessString).toBe('off -@all');
    const api = users.find((u) => u.UserName === 'autopilot-prod-api');
    expect(api).toMatchObject({
      UserId: 'autopilot-prod-api',
      AuthenticationMode: { Type: 'iam' },
    });
    const access = String(api?.AccessString);
    expect(access).toMatch(/^on ~ap:\* resetchannels -@all /);
    expect(access).not.toMatch(/@all\b.*\+@|\+flushall|\+keys|\+config|\+@dangerous/);
  });

  it('T-714: the workers user runs the same commands on crawl: keys only, never ap: keys', () => {
    const users = (
      Object.values(t.findResources('AWS::ElastiCache::User')) as { Properties: Props }[]
    ).map((u) => u.Properties);
    const workers = users.find((u) => u.UserName === 'autopilot-prod-workers');
    expect(workers).toMatchObject({
      UserId: 'autopilot-prod-workers',
      AuthenticationMode: { Type: 'iam' },
    });
    const access = String(workers?.AccessString);
    expect(access).toMatch(/^on ~crawl:\* resetchannels -@all /);
    expect(access).not.toContain('~ap:');
    const api = users.find((u) => u.UserName === 'autopilot-prod-api');
    expect(String(api?.AccessString)).not.toContain('crawl:');
    // Same command list; only the key pattern differs.
    expect(access.replace('~crawl:*', '')).toBe(String(api?.AccessString).replace('~ap:*', ''));
  });

  it('accepts 6379 only from the API, worker and crawl security groups (never privacy workers)', () => {
    const ingress = (
      Object.values(t.findResources('AWS::EC2::SecurityGroupIngress')) as { Properties: Props }[]
    ).filter((r) => r.Properties.FromPort === 6379);
    expect(ingress).toHaveLength(3);
    const sources = ingress.map((r) => JSON.stringify(r.Properties.SourceSecurityGroupId)).sort();
    for (const r of ingress) expect(r.Properties.CidrIp).toBeUndefined();
    expect(sources[0]).toMatch(/ComputeApiSg/);
    expect(sources[1]).toMatch(/ComputeCrawlWorkersSg/);
    expect(sources[2]).toMatch(/ComputeWorkersSg/);
    expect(sources.join(' ')).not.toMatch(/Privacy/);
  });

  it('the API, worker and crawl task roles connect, each as its own cache user alone', () => {
    const policies = Object.entries(t.findResources('AWS::IAM::Policy')) as [
      string,
      { Properties: Props },
    ][];
    const connect = policies.flatMap(([id, r]) =>
      statementsOf(r.Properties)
        .filter((s) => JSON.stringify(s.Action ?? '').includes('elasticache:'))
        .map((s) => ({ id, s: s })),
    );
    expect(connect).toHaveLength(3);
    const byRole = (re: RegExp) => connect.find((c) => re.test(c.id));
    for (const [role, user, other] of [
      [/ComputeApiTaskRole/, 'autopilot-prod-api', 'autopilot-prod-workers'],
      [/ComputeWorkersTaskRole/, 'autopilot-prod-workers', 'autopilot-prod-api'],
      // T-950: the crawl fleet spends the same per-host budget as its own `crawl:` cache user.
      [/ComputeCrawlWorkersTaskRole/, 'autopilot-prod-workers', 'autopilot-prod-api'],
    ] as const) {
      const c = byRole(role);
      expect(c?.s.Action).toBe('elasticache:Connect');
      const res = JSON.stringify(c?.s.Resource);
      expect(res).toMatch(/CacheValkey/);
      expect(res).toContain(`:user:${user}`);
      expect(res).not.toContain(`:user:${other}`);
      expect(res).not.toContain('*');
    }
    expect(connect.map((c) => c.id).join(' ')).not.toMatch(/Privacy/);
  });

  it('throttling, a near-full cache and kv.unavailable logs page the alarm topic', () => {
    for (const name of [
      'autopilot-prod-KvThrottled',
      'autopilot-prod-KvNearFull',
      'autopilot-prod-kv-unavailable',
      'autopilot-prod-crawl-budget-unavailable',
      'autopilot-prod-crawl-host-budget-high',
    ]) {
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: name,
        AlarmActions: Match.anyValue(),
      });
    }
  });

  it('T-953 AC 4: a terms review task open for 14 days raises an alarm', () => {
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-terms-task-overdue',
      MetricName: 'TermsTaskOverdue',
      AlarmActions: Match.anyValue(),
    });
  });

  it('T-713: each paced route alarms when its spend forecast stays over 80% for 3 passes', () => {
    for (const route of ['extractRequirements', 'extractKnockouts']) {
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `autopilot-prod-spend-forecast-high-${route}`,
        MetricName: 'SpendForecastRatio',
        Dimensions: [{ Name: 'Route', Value: route }],
        Threshold: 0.8,
        EvaluationPeriods: 3,
        Period: 900,
        AlarmActions: Match.anyValue(),
      });
    }
  });

  it('CO-20: alarms on export lag (missing data breaches), failure and a day with missing rows', () => {
    for (const stream of ['audit', 'staff']) {
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `autopilot-prod-audit-export-lag-${stream}`,
        MetricName: 'AuditExportLagSeconds',
        Dimensions: [{ Name: 'Stream', Value: stream }],
        Threshold: 900,
        EvaluationPeriods: 3,
        TreatMissingData: 'breaching',
      });
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `autopilot-prod-audit-export-gap-${stream}`,
        MetricName: 'AuditExportGapDays',
        Threshold: 1,
        Period: 86400,
      });
    }
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-audit-export-failed',
      MetricName: 'AuditExportFailed',
    });
    const filters = JSON.stringify(
      nestedStacks(built.stacks.prod.platform).map((n) =>
        Template.fromStack(n).findResources('AWS::Logs::MetricFilter'),
      ),
    );
    for (const e of ['audit.export.lag', 'audit.export.failed', 'audit.export.gap'])
      expect(filters).toContain(e);
  });

  it('the KV key secret is injected into the API only', () => {
    expect(SECRETS_BY_SERVICE.api).toContain('kv-key-secret');
    expect(SECRETS_BY_SERVICE.workers).not.toContain('kv-key-secret');
    expect(SECRETS_BY_SERVICE.privacyWorkers).not.toContain('kv-key-secret');
  });

  it('T-714: the crawl key secret is injected into the general workers only', () => {
    expect(SECRETS_BY_SERVICE.workers).toContain('crawl-key-secret');
    expect(SECRETS_BY_SERVICE.api).not.toContain('crawl-key-secret');
    expect(SECRETS_BY_SERVICE.privacyWorkers).not.toContain('crawl-key-secret');
  });
});

describe('T-717: push secrets use a dedicated key; the API seals, the workers open', () => {
  const platform = built.stacks.prod.platform;
  const policies = [...resources(platform)]
    .filter(([, r]) => r.Type === 'AWS::IAM::Policy')
    .map(([id, r]) => ({ id, statements: statementsOf(r.Properties ?? {}) }));
  const sid = (name: string) =>
    policies.flatMap((p) =>
      p.statements
        .filter((s) => (s as { Sid?: string }).Sid === name)
        .map((s) => ({ policy: p.id, statement: s })),
    );

  it('API role: kms:Encrypt only, bound to purpose=push and the user and subscription ids', () => {
    const found = sid('PushSecretSealOnly');
    expect(found).toHaveLength(1);
    expect(found[0]?.policy).toMatch(/Api/);
    expect(found[0]?.statement.Action).toBe('kms:Encrypt');
    const text = JSON.stringify(found[0]?.statement);
    expect(text).toContain('"kms:EncryptionContext:purpose":"push"');
    expect(text).toContain('kms:EncryptionContext:subscription_id');
    expect(text).toContain('kms:EncryptionContext:user_id');
  });

  it('Workers role: kms:Decrypt with the same context; no other role can decrypt', () => {
    const found = sid('PushSecretOpen');
    expect(found).toHaveLength(1);
    expect(found[0]?.policy).toMatch(/Workers/);
    expect(found[0]?.policy).not.toMatch(/PrivacyWorkers/);
    expect(found[0]?.statement.Action).toBe('kms:Decrypt');
    expect(JSON.stringify(found[0]?.statement)).toContain('"kms:EncryptionContext:purpose":"push"');
    const keyIds = [...resources(platform)]
      .filter(([id, r]) => r.Type === 'AWS::KMS::Key' && id.includes('Notify'))
      .map(([id]) => id);
    expect(keyIds).toHaveLength(1);
    const openers = policies.flatMap((p) =>
      p.statements
        .filter((s) => JSON.stringify(s).includes(keyIds[0] ?? '?'))
        .filter((s) => asArray(s.Action).some((a) => a === 'kms:Decrypt' || a === 'kms:*'))
        .map((s) => (s as { Sid?: string }).Sid ?? p.id),
    );
    expect(openers).toEqual(['PushSecretOpen']);
  });

  it('the notify key rotates and has its own alias', () => {
    const t = Template.fromStack(platform);
    t.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    t.hasResourceProperties('AWS::KMS::Alias', { AliasName: 'alias/autopilot/prod/notify' });
  });

  it('alarms on a Decrypt of the notify key by any caller other than the workers role', () => {
    const t = Template.fromStack(platform);
    const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('NotifyKeyOtherCaller'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('Decrypt');
    // Both branches: another role, and any identity with no session issuer (user, root).
    expect(pattern).toMatch(/sessionIssuer\.arn\s*!=/);
    expect(pattern).toMatch(/userIdentity\.type\s*!=\s*\\"AssumedRole\\"/);
    expect(pattern).toContain('||');
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-NotifyKeyOtherCaller',
      AlarmActions: Match.anyValue(),
    });
  });

  it('alarms on any use of the import key by a caller other than the workers or API role', () => {
    const t = Template.fromStack(platform);
    const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('ImportKeyOtherCaller'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('Decrypt');
    expect(pattern).toContain('GenerateDataKey');
    // Both allowed roles are excluded, and identities with no session issuer still count.
    expect(pattern.match(/sessionIssuer\.arn\s*!=/g)).toHaveLength(2);
    expect(pattern).toMatch(/userIdentity\.type\s*!=\s*\\"AssumedRole\\"/);
    expect(pattern).toContain('||');
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-ImportKeyOtherCaller',
      AlarmActions: Match.anyValue(),
    });
  });

  it('CO-18: without Gmail configured there is no gmail workers role, and only the privacy workers are excepted', () => {
    const t = Template.fromStack(platform);
    expect(
      Object.keys(t.toJSON().Resources as object).filter((id) => /GmailWorkers/.test(id)),
    ).toEqual([]);
    const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('CredentialsKeyOtherCaller'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern.match(/sessionIssuer\.arn\s*!=/g)).toHaveLength(1);
    expect(pattern).toContain('ComputePrivacyWorkersTaskRole');
  });

  it('TM-INB-01: alarms on a Decrypt of the credentials key by any caller but the gmail and privacy workers', () => {
    const t = Template.fromStack(build({ ...TEST_CONTEXT, ...GMAIL_CONTEXT }).stacks.prod.platform);
    const filters = Object.values(t.findResources('AWS::Logs::MetricFilter')).filter((f) =>
      JSON.stringify(f).includes('CredentialsKeyOtherCaller'),
    );
    expect(filters).toHaveLength(1);
    const pattern = JSON.stringify(filters[0]);
    expect(pattern).toContain('Decrypt');
    expect(pattern).toContain('KeysCredentials');
    // Gmail and privacy workers are excluded (CO-18); the general workers, the API role and
    // identities with no session issuer (user, root) still count.
    expect(pattern.match(/sessionIssuer\.arn\s*!=/g)).toHaveLength(2);
    expect(pattern).toContain('ComputeGmailWorkersTaskRole');
    expect(pattern).toContain('ComputePrivacyWorkersTaskRole');
    expect(pattern).not.toContain('ComputeWorkersTaskRole');
    expect(pattern).not.toContain('ComputeApiTaskRole');
    expect(pattern).toMatch(/userIdentity\.type\s*!=\s*\\"AssumedRole\\"/);
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-prod-CredentialsKeyOtherCaller',
      Threshold: 1,
      AlarmActions: Match.anyValue(),
    });
  });

  it('K_notify is injected into the API and the workers, never the privacy workers', () => {
    expect(SECRETS_BY_SERVICE.api).toContain('notify-hmac-key');
    expect(SECRETS_BY_SERVICE.workers).toContain('notify-hmac-key');
    expect(SECRETS_BY_SERVICE.privacyWorkers).not.toContain('notify-hmac-key');
  });
});
