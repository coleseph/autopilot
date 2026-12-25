import { Aws, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { GITHUB_REPO, type EnvConfig } from '../config.js';
import {
  clusterName,
  deployParameterPrefix,
  deployRoleName,
  migrateExecutionRoleName,
  migrateFamily,
  migrateLogGroupName,
  MOBILE_SYMBOLS_PREFIX,
  MOBILE_RELEASE_ENVIRONMENT,
  mobileSymbolsBucketName,
  mobileSymbolsUploadRoleName,
  platformStackName,
} from '../names.js';
import { taskRoleName } from '../org-guardrails.js';
import { IMAGE_NAMES } from '../constructs/registry.js';
import { ServiceConnectTls } from '../constructs/service-connect-tls.js';

export interface CiStackProps extends StackProps {
  readonly config: EnvConfig;
  /** Reuse an existing GitHub OIDC provider (only one is allowed per account). */
  readonly existingOidcProviderArn?: string | undefined;
  /** The previous environment in the promotion order: its registry is where this one's images come from. */
  readonly promoteFrom?: { readonly env: string; readonly account: string } | undefined;
}

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com';

/** OIDC `sub` for a deploy job in `environment` running on refs/heads/main. */
/**
 * OIDC `sub` pattern for the phone release workflow's symbols upload (T-939): only a job in the
 * `mobile-release-<env>` GitHub environment (never the deploy environments, never the signing
 * environment), on a `mobile-v*` tag. The repository's subject template
 * is [repo, context, ref] (docs/runbooks/infra.md), so the tag is part of `sub` and the match is a
 * pattern. The trust also pins the GitHub-specific claims STS validates (IAM "Available keys for
 * OIDC federation"): `environment` exactly, and `job_workflow_ref` to the release workflow at a
 * release tag. One environment per account: a dev release cannot write prod.
 */
export function symbolsUploadSubject(environment: string): string {
  return `repo:${GITHUB_REPO}:environment:${MOBILE_RELEASE_ENVIRONMENT(environment)}:ref:refs/tags/mobile-v*`;
}

/** The workflow file at a release tag, as the `job_workflow_ref` claim names it. */
function symbolsUploadWorkflowRef(): string {
  return `${GITHUB_REPO}/.github/workflows/mobile-release.yml@refs/tags/mobile-v*`;
}

export function deploySubject(environment: string): string {
  return `repo:${GITHUB_REPO}:environment:${environment}:ref:refs/heads/main`;
}
/** Default CDK bootstrap qualifier. */
const CDK_QUALIFIER = 'hnb659fds';

/**
 * GitHub Actions deploy identity for one environment. CI exchanges its OIDC
 * token for this role; there are no long-lived AWS keys anywhere. The role can
 * do exactly one thing: assume the CDK bootstrap roles of this account and
 * region, so what a deploy may change is bounded by the bootstrap's
 * CloudFormation execution policy (see docs/runbooks/infra.md).
 */
export class CiStack extends Stack {
  public readonly deployRole: iam.Role;
  /** T-936 D7: the phone release workflow's only AWS identity: put symbols, nothing else. */
  public readonly symbolsUploadRole: iam.Role;

  constructor(scope: Construct, id: string, props: CiStackProps) {
    super(scope, id, props);
    const { config } = props;

    const provider =
      props.existingOidcProviderArn !== undefined
        ? iam.OidcProviderNative.fromOidcProviderArn(
            this,
            'GithubOidc',
            props.existingOidcProviderArn,
          )
        : new iam.OidcProviderNative(this, 'GithubOidc', {
            url: `https://${GITHUB_OIDC_HOST}`,
            clientIds: ['sts.amazonaws.com'],
          });

    this.deployRole = new iam.Role(this, 'GithubDeployRole', {
      roleName: deployRoleName(config.name),
      description: `GitHub Actions (${GITHUB_REPO}, environment ${config.name}) deploys via CDK`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com',
          // T-005 S5: only the protected environment, and only from main. Needs
          // the repo's OIDC subject template set to [repo, context, ref]
          // (docs/runbooks/infra.md); the default subject cannot match.
          [`${GITHUB_OIDC_HOST}:sub`]: deploySubject(config.name),
        },
      }),
    });
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AssumeCdkBootstrapRoles',
        actions: ['sts:AssumeRole', 'sts:TagSession'],
        resources: [
          `arn:aws:iam::${this.account}:role/cdk-${CDK_QUALIFIER}-*-role-${this.account}-${this.region}`,
        ],
      }),
    );
    // V12.3.3: the deploy role never reads the Service Connect TLS key secrets (the same deny every
    // platform role carries; ECS's infrastructure role is the only reader).
    ServiceConnectTls.denySecretRead(this, 'DenyServiceConnectTlsKeys', this.deployRole);
    this.grantPipeline(config.name);
    this.symbolsUploadRole = new iam.Role(this, 'MobileSymbolsUploadRole', {
      roleName: mobileSymbolsUploadRoleName(config.name),
      description: `GitHub Actions (${GITHUB_REPO}, environment ${config.name}) uploads phone release symbols`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com',
          [`${GITHUB_OIDC_HOST}:environment`]: MOBILE_RELEASE_ENVIRONMENT(config.name),
        },
        StringLike: {
          [`${GITHUB_OIDC_HOST}:sub`]: symbolsUploadSubject(config.name),
          [`${GITHUB_OIDC_HOST}:job_workflow_ref`]: symbolsUploadWorkflowRef(),
        },
      }),
    });
    this.grantSymbolsUpload(config.name);
    if (props.promoteFrom !== undefined) this.grantPromotion(props.promoteFrom);
  }

  /**
   * T-936 D7: the release workflow (T-939) uploads a build's symbols under `symbols/<buildId>/`.
   * Put only: no read, list or delete, and the key is usable only through S3 for this bucket. The
   * deploy role gets none of this: a main-branch deploy never writes symbols.
   */
  private grantSymbolsUpload(env: string): void {
    const bucketArn = `arn:aws:s3:::${mobileSymbolsBucketName(env, this.account || Aws.ACCOUNT_ID)}`;
    this.symbolsUploadRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'MobileSymbolsPut',
        actions: ['s3:PutObject'],
        resources: [`${bucketArn}/${MOBILE_SYMBOLS_PREFIX}*`],
      }),
    );
    this.symbolsUploadRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'MobileSymbolsEncrypt',
        actions: ['kms:GenerateDataKey'],
        resources: [`arn:aws:kms:${this.region}:${this.account}:key/*`],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${this.region}.amazonaws.com`,
            'kms:EncryptionContext:aws:s3:arn': bucketArn,
          },
        },
      }),
    );
  }

  /**
   * What the deploy job does besides `cdk deploy` (T-702 section 8): push the images, run the migrate
   * task once and read how it ended, and record the last good digests. Every statement names the
   * environment's own resources; nothing here can start any other task or touch any other repository.
   */
  private grantPipeline(env: string): void {
    const { account, region } = this;
    const role = this.deployRole;
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EcrLogin',
        actions: ['ecr:GetAuthorizationToken'],
        resources: ['*'], // the action has no resource-level permissions
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EcrPushImages',
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:BatchGetImage',
          'ecr:CompleteLayerUpload',
          'ecr:DescribeImageScanFindings',
          'ecr:DescribeImages',
          'ecr:GetDownloadUrlForLayer',
          'ecr:InitiateLayerUpload',
          'ecr:PutImage',
          'ecr:UploadLayerPart',
        ],
        resources: IMAGE_NAMES.map(
          (n) => `arn:aws:ecr:${region}:${account}:repository/autopilot/${n}`,
        ),
      }),
    );
    const execRole = `arn:aws:iam::${account}:role/${migrateExecutionRoleName(env)}`;
    const taskRole = `arn:aws:iam::${account}:role/${taskRoleName(env, 'migrate')}`;
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RunMigrateTask',
        actions: ['ecs:RunTask'],
        resources: [`arn:aws:ecs:${region}:${account}:task-definition/${migrateFamily(env)}:*`],
        conditions: {
          ArnEquals: {
            'ecs:cluster': `arn:aws:ecs:${region}:${account}:cluster/${clusterName(env)}`,
          },
        },
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PassMigrateRoles',
        actions: ['iam:PassRole'],
        resources: [execRole, taskRole],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadMigrateTask',
        actions: ['ecs:DescribeTasks'],
        resources: [`arn:aws:ecs:${region}:${account}:task/${clusterName(env)}/*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DescribeTaskDefinition',
        actions: ['ecs:DescribeTaskDefinition'],
        resources: ['*'], // the action has no resource-level permissions
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadMigrateLogs',
        actions: ['logs:GetLogEvents'],
        resources: [
          `arn:aws:logs:${region}:${account}:log-group:${migrateLogGroupName(env)}:log-stream:*`,
        ],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadStackOutputs',
        actions: ['cloudformation:DescribeStacks'],
        resources: [
          `arn:aws:cloudformation:${region}:${account}:stack/${platformStackName(env)}/*`,
        ],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'LastGoodDigests',
        actions: ['ssm:GetParameter', 'ssm:PutParameter'],
        resources: [`arn:aws:ssm:${region}:${account}:parameter${deployParameterPrefix(env)}/*`],
      }),
    );
  }

  /**
   * Promotion pulls images by digest from the previous environment's registry (its repository policy
   * names this role). Read only, on those five repositories; the push statement above stays this
   * account's own registry.
   */
  private grantPromotion(from: { readonly env: string; readonly account: string }): void {
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PromotionPullFromPrevious',
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:BatchGetImage',
          'ecr:DescribeImages',
          'ecr:GetDownloadUrlForLayer',
        ],
        resources: IMAGE_NAMES.map(
          (n) => `arn:aws:ecr:${this.region}:${from.account}:repository/autopilot/${n}`,
        ),
      }),
    );
    // The previous registry's repositories are encrypted with its key; the key policy there allows this
    // role to decrypt only through ECR, and this is the matching identity side of that cross-account grant.
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PromotionDecryptViaEcr',
        actions: ['kms:Decrypt', 'kms:DescribeKey'],
        resources: [`arn:aws:kms:${this.region}:${from.account}:key/*`],
        conditions: { StringEquals: { 'kms:ViaService': `ecr.${this.region}.amazonaws.com` } },
      }),
    );
  }
}
