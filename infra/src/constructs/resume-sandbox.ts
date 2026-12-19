import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

export interface ResumeSandboxProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly logKey: kms.IKey;
  /** Image tag pushed by the deploy pipeline; the function is updated with each release. */
  readonly imageTag?: string;
}

/**
 * The resume extractor (T-203, docs/design/T-203.md section 4.1, TM-FIL-01). Untrusted PDF and
 * DOCX bytes arrive in the invocation payload and text leaves in the response, so the function
 * needs no data access at all:
 * - isolated `data` subnets with a security group that allows no egress (no internet, no AWS
 *   APIs, no metadata service);
 * - an execution role that can write its own log group and manage the ENIs Lambda needs to
 *   attach to the VPC, nothing else (no S3, KMS, Secrets Manager or database);
 * - 1024 MB, 30 s, reserved concurrency 10, no environment variables at all (NODE_OPTIONS is baked into the image, so there is nothing to
 *   encrypt and nothing a deploy could add by mistake; CKV_AWS_173).
 */
export class ResumeSandbox extends Construct {
  public readonly fn: lambda.DockerImageFunction;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: ResumeSandboxProps) {
    super(scope, id);
    const { account, region } = Stack.of(this);

    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
      encryptionKey: props.logKey,
      removalPolicy: props.config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc: props.vpc,
      description: 'Resume extractor: no ingress, no egress',
      allowAllOutbound: false,
    });

    const role = new iam.Role(this, 'Role', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Resume extractor: own logs and VPC ENIs only; no data access',
    });
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'OwnLogsOnly',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [logGroup.logGroupArn, `${logGroup.logGroupArn}:*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'VpcAttach',
        actions: [
          'ec2:CreateNetworkInterface',
          'ec2:DescribeNetworkInterfaces',
          'ec2:DeleteNetworkInterface',
          'ec2:AssignPrivateIpAddresses',
          'ec2:UnassignPrivateIpAddresses',
        ],
        // ENI actions do not support resource-level permissions for create/describe.
        resources: ['*'],
        conditions: { StringEquals: { 'aws:RequestedRegion': region } },
      }),
    );

    const repositoryName = 'autopilot/resume-extract';
    const repo = ecr.Repository.fromRepositoryAttributes(this, 'Repo', {
      repositoryName,
      repositoryArn: `arn:aws:ecr:${region}:${account}:repository/${repositoryName}`,
    });
    this.fn = new lambda.DockerImageFunction(this, 'Fn', {
      description: 'T-203 sandboxed resume text extraction (no network, no data access)',
      code: lambda.DockerImageCode.fromEcr(repo, { tagOrDigest: props.imageTag ?? 'bootstrap' }),
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: Duration.seconds(30),
      reservedConcurrentExecutions: 10,
      role,
      vpc: props.vpc,
      vpcSubnets: { subnetGroupName: 'data' },
      securityGroups: [this.securityGroup],
      allowPublicSubnet: false,
      logGroup,
      retryAttempts: 0,
    });
  }

  /** The workers role may invoke the extractor, and nothing else may. */
  grantInvoke(grantee: iam.IGrantable): void {
    // The unqualified function ARN only (grantInvoke would also add `<arn>:*` for versions).
    grantee.grantPrincipal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvokeResumeExtractor',
        actions: ['lambda:InvokeFunction'],
        resources: [this.fn.functionArn],
      }),
    );
  }
}
