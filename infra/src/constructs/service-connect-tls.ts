import { Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import * as acmpca from 'aws-cdk-lib/aws-acmpca';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { KEY_USE_NAMESPACE } from './key-use-alarm.js';

/** Secrets Manager names that ECS creates for Service Connect TLS private keys (AWS documents the prefix). */
export const SC_SECRET_ARN_PATTERN = 'arn:aws:secretsmanager:*:*:secret:ecs-sc!*';

/** The metric an alarm on a failed rotation of those secrets counts (from CloudTrail). */
export const SC_ROTATION_METRIC = 'ServiceConnectTlsRotationFailed';

export interface ServiceConnectTlsProps {
  readonly envName: string;
  readonly retainData: boolean;
  readonly trailLogGroup: logs.ILogGroup;
  readonly topic: sns.ITopic;
}

/** The block ECS needs on a Service Connect service to terminate TLS (CfnService `Tls`). */
export interface ServiceConnectTlsBlock {
  readonly caArn: string;
  readonly roleArn: string;
  readonly kmsKeyArn: string;
}

/**
 * Transport encryption for the one Service Connect link that carries file bytes: workers to clamd
 * (ASVS V12.3.3, docs/design/V12.3.3.md). ECS issues a short-lived certificate to each task's proxy
 * from this private CA (a root in short-lived mode: $50 a month, certificates up to 7 days), and keeps
 * the private keys in Secrets Manager secrets named `ecs-sc!*`, encrypted by the key below. Nothing
 * in application code changes; clamd still listens on localhost in its task.
 *
 * Who may touch the key material (all of it enforced here and tested):
 * - the CA is used only by ECS through the infrastructure role (trust: ecs.amazonaws.com, this account);
 * - that role may issue only from this CA, and the CA key never leaves ACM PCA;
 * - the KMS key is usable only by that role (an explicit deny covers everyone else);
 * - `GetSecretValue` on `ecs-sc!*` is denied to every task, execution and human role (`denySecretRead`).
 */
export class ServiceConnectTls extends Construct {
  public readonly authority: acmpca.CfnCertificateAuthority;
  public readonly role: iam.Role;
  public readonly key: kms.Key;
  public readonly rotationAlarm: cw.Alarm;

  constructor(scope: Construct, id: string, props: ServiceConnectTlsProps) {
    super(scope, id);
    const { account } = Stack.of(this);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    this.authority = new acmpca.CfnCertificateAuthority(this, 'Authority', {
      type: 'ROOT',
      keyAlgorithm: 'EC_prime256v1',
      signingAlgorithm: 'SHA256WITHECDSA',
      usageMode: 'SHORT_LIVED_CERTIFICATE',
      subject: {
        commonName: `autopilot-${props.envName}-service-connect`,
        organization: 'Autopilot',
      },
    });
    this.authority.applyRemovalPolicy(removalPolicy);
    Tags.of(this.authority).add('AmazonECSManaged', 'true');
    // A root CA has to sign its own certificate before it can issue anything.
    const rootCertificate = new acmpca.CfnCertificate(this, 'RootCertificate', {
      certificateAuthorityArn: this.authority.attrArn,
      certificateSigningRequest: this.authority.attrCertificateSigningRequest,
      signingAlgorithm: 'SHA256WITHECDSA',
      templateArn: 'arn:aws:acm-pca:::template/RootCACertificate/V1',
      validity: { type: 'YEARS', value: 10 },
    });
    new acmpca.CfnCertificateAuthorityActivation(this, 'Activation', {
      certificateAuthorityArn: this.authority.attrArn,
      certificate: rootCertificate.attrCertificate,
      status: 'ACTIVE',
    });

    this.role = new iam.Role(this, 'InfrastructureRole', {
      assumedBy: new iam.PrincipalWithConditions(new iam.ServicePrincipal('ecs.amazonaws.com'), {
        StringEquals: { 'aws:SourceAccount': account },
      }),
      description:
        'ECS infrastructure role for Service Connect TLS: issues certificates, keeps their keys',
    });
    // AWS's managed policy for this role (AmazonECSInfrastructureRolePolicyForServiceConnectTransportLayerSecurity)
    // copied as a customer policy, with the acm-pca statements narrowed from "*" to this one CA. ECS only
    // acts on authorities tagged AmazonECSManaged=true, so the CA carries that tag.
    const secrets = 'arn:aws:secretsmanager:*:*:secret:ecs-sc!*';
    const sameAccount = { 'aws:ResourceAccount': '${aws:PrincipalAccount}' };
    const ecsCreated = {
      ArnLike: {
        'aws:RequestTag/AmazonECSCreated': [
          'arn:aws:ecs:*:*:service/*/*',
          'arn:aws:ecs:*:*:task-set/*/*',
        ],
      },
      StringEquals: { 'aws:RequestTag/AmazonECSManaged': 'true', ...sameAccount },
    };
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'CreateSecret',
        actions: ['secretsmanager:CreateSecret', 'secretsmanager:TagResource'],
        resources: [secrets],
        conditions: ecsCreated,
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RotateTLSCertificateSecret',
        actions: [
          'secretsmanager:UpdateSecret',
          'secretsmanager:GetSecretValue',
          'secretsmanager:PutSecretValue',
          'secretsmanager:DeleteSecret',
          'secretsmanager:RotateSecret',
          'secretsmanager:UpdateSecretVersionStage',
        ],
        resources: [secrets],
        conditions: {
          StringEquals: {
            'secretsmanager:ResourceTag/aws:secretsmanager:owningService': 'ecs-sc',
            ...sameAccount,
          },
        },
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DescribeTLSCertificateSecret',
        actions: ['secretsmanager:DescribeSecret'],
        resources: [secrets],
        conditions: { StringEquals: sameAccount },
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadOurCa',
        actions: [
          'acm-pca:GetCertificate',
          'acm-pca:GetCertificateAuthorityCertificate',
          'acm-pca:DescribeCertificateAuthority',
        ],
        resources: [this.authority.attrArn],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'IssueEndEntityCertificatesFromOurCa',
        actions: ['acm-pca:IssueCertificate'],
        resources: [this.authority.attrArn],
        conditions: {
          StringEquals: {
            'acm-pca:TemplateArn': 'arn:aws:acm-pca:::template/EndEntityCertificate/V1',
          },
        },
      }),
    );

    this.key = new kms.Key(this, 'Key', {
      alias: `alias/autopilot/${props.envName}/serviceconnecttls`,
      description: `Autopilot ${props.envName}: Service Connect TLS private-key secrets`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy,
    });
    // ECS documents these four actions for the infrastructure role; only symmetric keys work.
    this.key.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowServiceConnectTlsRole',
        principals: [new iam.ArnPrincipal(this.role.roleArn)],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:GenerateDataKey',
          'kms:GenerateDataKeyPair',
          'kms:DescribeKey',
        ],
        resources: ['*'],
      }),
    );
    // The account root delegation lets IAM grant a key to anyone; this deny is what makes the role the
    // only user. Key administration (rotation, policy, deletion) is untouched.
    this.key.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyUseExceptServiceConnectTlsRole',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:ReEncryptFrom',
          'kms:ReEncryptTo',
          'kms:GenerateDataKey',
          'kms:GenerateDataKeyWithoutPlaintext',
          'kms:GenerateDataKeyPair',
          'kms:GenerateDataKeyPairWithoutPlaintext',
        ],
        resources: ['*'],
        // BoolIfExists keeps the deny off AWS service principals acting as themselves (for example
        // secretsmanager.amazonaws.com), which would otherwise be refused and could break rotation. A
        // service-linked role is an IAM role, not a service principal, so it stays denied: if the first staging
        // rotation shows ECS using AWSServiceRoleForECS, add an ArnNotLike on that role. Every IAM role and
        // user, root included, stays denied.
        conditions: {
          StringNotEquals: { 'aws:PrincipalArn': this.role.roleArn },
          BoolIfExists: { 'aws:PrincipalIsAWSService': 'false' },
        },
      }),
    );

    // ECS rotates the certificates through Secrets Manager. A failed rotation is a CloudTrail event, and
    // an unrotated certificate expires within seven days and cuts the workers off from the scanner.
    // AWS publishes no metric for a certificate's remaining life, so this and ScannerDown are the signals.
    new logs.MetricFilter(this, 'RotationFailedFilter', {
      logGroup: props.trailLogGroup,
      filterPattern: logs.FilterPattern.all(
        logs.FilterPattern.stringValue('$.eventSource', '=', 'secretsmanager.amazonaws.com'),
        logs.FilterPattern.stringValue('$.eventName', '=', 'RotationFailed'),
      ),
      metricNamespace: KEY_USE_NAMESPACE,
      metricName: SC_ROTATION_METRIC,
      metricValue: '1',
    });
    this.rotationAlarm = new cw.Alarm(this, 'RotationFailedAlarm', {
      alarmName: `autopilot-${props.envName}-${SC_ROTATION_METRIC}`,
      alarmDescription:
        'A Service Connect TLS certificate failed to rotate. Certificates live at most 7 days: fix before the workers lose the scanner (docs/runbooks/infra.md, Service Connect TLS).',
      metric: new cw.Metric({
        namespace: KEY_USE_NAMESPACE,
        metricName: SC_ROTATION_METRIC,
        statistic: 'Sum',
        period: Duration.hours(1),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.rotationAlarm.addAlarmAction(new cwActions.SnsAction(props.topic));
  }

  /** What ECS needs on the scanner service entry. */
  public block(): ServiceConnectTlsBlock {
    return {
      caArn: this.authority.attrArn,
      roleArn: this.role.roleArn,
      kmsKeyArn: this.key.keyArn,
    };
  }

  /**
   * Denies reading the TLS private-key secrets to these roles: only ECS's infrastructure role may. One
   * managed policy attached to all of them (not a policy per role, which would add a resource for each
   * and push the platform stack toward the 450-resource planning limit).
   */
  public static denySecretRead(
    scope: Construct,
    id: string,
    ...roles: iam.IRole[]
  ): iam.ManagedPolicy {
    return new iam.ManagedPolicy(scope, id, {
      description: 'Denies GetSecretValue on the Service Connect TLS key secrets (V12.3.3)',
      roles,
      statements: [
        new iam.PolicyStatement({
          sid: 'DenyServiceConnectTlsKeys',
          effect: iam.Effect.DENY,
          actions: ['secretsmanager:GetSecretValue'],
          resources: [SC_SECRET_ARN_PATTERN],
        }),
      ],
    });
  }
}

/**
 * The one place that reaches under the L2 service: CDK has no `tls` on a Service Connect service
 * (only the L1 `CfnService` has). The L2 renders its service list late, so this addresses entry 0, which
 * is right only for a service that exposes exactly one port (the scanner); a synth test asserts that
 * the entry carrying the block is the scanner's and that no other entry has one.
 */
export function enableServiceConnectTls(
  service: ecs.FargateService,
  tls: ServiceConnectTlsBlock,
): void {
  const cfn = service.node.defaultChild as ecs.CfnService;
  cfn.addPropertyOverride('ServiceConnectConfiguration.Services.0.Tls', {
    IssuerCertificateAuthority: { AwsPcaAuthorityArn: tls.caArn },
    KmsKey: tls.kmsKeyArn,
    RoleArn: tls.roleArn,
  });
}
