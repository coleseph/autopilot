import { Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { GITHUB_REPO, type EnvConfig } from '../config.js';

export interface CiStackProps extends StackProps {
  readonly config: EnvConfig;
  /** Reuse an existing GitHub OIDC provider (only one is allowed per account). */
  readonly existingOidcProviderArn?: string | undefined;
}

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com';

/** OIDC `sub` for a deploy job in `environment` running on refs/heads/main. */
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
      roleName: `autopilot-${config.name}-github-deploy`,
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
  }
}
