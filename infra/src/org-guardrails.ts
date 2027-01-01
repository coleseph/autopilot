/**
 * Organization guardrail for production data access (docs/design/T-512.md section 6, CO-15).
 *
 * An SCP lives in the organization's management account, not in the stacks this app deploys, so it
 * is kept here as a typed document: `infra/org/database-access.scp.json` is generated from it (a test
 * keeps the two equal) and is applied once by hand (docs/runbooks/infra.md, "Organization SCP").
 *
 * The exemptions are role names this app fixes, so the patterns cannot drift from what is deployed:
 * `autopilot-<env>-<service>-task` (Compute task roles) and `autopilot-breakglass-<env>`.
 */

export const TASK_ROLE_NAME_PATTERN = 'autopilot-*-task';
export const BREAKGLASS_ROLE_NAME_PATTERN = 'autopilot-breakglass-*';
/**
 * The only principals that may create or change the exempt roles: CloudFormation's execution role
 * from the CDK bootstrap (default qualifier) and the GitHub deploy role (ci-stack.ts).
 */
export const DEPLOY_ROLE_NAME_PATTERNS = [
  'cdk-hnb659fds-cfn-exec-role-*',
  'autopilot-*-github-deploy',
] as const;

/** IAM writes that would let someone take over an exempt role's name or what it can do. */
export const ROLE_TAMPER_ACTIONS = [
  'iam:CreateRole',
  'iam:DeleteRole',
  'iam:UpdateRole',
  'iam:UpdateAssumeRolePolicy',
  'iam:PutRolePolicy',
  'iam:DeleteRolePolicy',
  'iam:AttachRolePolicy',
  'iam:DetachRolePolicy',
  'iam:PutRolePermissionsBoundary',
  'iam:DeleteRolePermissionsBoundary',
] as const;

/** The fixed execution role name of the API: the job mail stack attaches the address-key read to it (T-1017). */
export function apiExecutionRoleName(envName: string): string {
  return `autopilot-${envName}-api-exec`;
}

/** The fixed task role name for a Compute service (see compute.ts). */
export function taskRoleName(envName: string, service: string): string {
  return `autopilot-${envName}-${service}-task`;
}

interface ScpStatement {
  readonly Sid: string;
  readonly Effect: 'Deny';
  readonly Action: string[];
  readonly Resource: '*' | string[];
  readonly Condition?: Record<string, Record<string, string[]>>;
}

export interface ScpDocument {
  readonly Version: '2012-10-17';
  readonly Statement: ScpStatement[];
}

export function databaseAccessScp(): ScpDocument {
  const role = (name: string): string => `arn:aws:iam::*:role/${name}`;
  return {
    Version: '2012-10-17',
    Statement: [
      {
        // IAM database auth: only the app's task roles and the break-glass role may mint a token.
        Sid: 'DenyDatabaseLoginExceptAppAndBreakglass',
        Effect: 'Deny',
        Action: ['rds-db:connect'],
        Resource: '*',
        Condition: {
          ArnNotLike: {
            'aws:PrincipalArn': [role(TASK_ROLE_NAME_PATTERN), role(BREAKGLASS_ROLE_NAME_PATTERN)],
          },
        },
      },
      {
        // The login exemption is by role name, so nobody but the deploy pipeline may create, re-trust
        // or re-permission a role with one of those names.
        Sid: 'DenyExemptRoleChangesExceptDeploy',
        Effect: 'Deny',
        Action: [...ROLE_TAMPER_ACTIONS],
        Resource: [role(TASK_ROLE_NAME_PATTERN), role(BREAKGLASS_ROLE_NAME_PATTERN)],
        Condition: {
          ArnNotLike: { 'aws:PrincipalArn': DEPLOY_ROLE_NAME_PATTERNS.map(role) },
        },
      },
      {
        // Console query paths (RDS Data API, Query Editor v2 and its saved queries): nobody uses them.
        Sid: 'DenyConsoleQueryEditors',
        Effect: 'Deny',
        Action: ['rds-data:*', 'sqlworkbench:*', 'dbqms:*'],
        Resource: '*',
      },
    ],
  };
}

/** The document committed at infra/org/database-access.scp.json (prettier formats the file). */
export function databaseAccessScpJson(): string {
  return `${JSON.stringify(databaseAccessScp(), null, 2)}\n`;
}

/**
 * T-1013 section 9: employers keep writing to the job mail domain for years, and whoever took it over
 * would read their replies. Nobody may delete the domain, its zone or its DNSSEC, move it, or let it
 * lapse, and nobody may change the key that every address hangs on. No role is spared, since an
 * administrator could make one with that name: on the rare day it is needed, the policy is detached
 * in the management account. Applied by hand like the policy above, after the domain works.
 */
export function jobMailDomainScp(): ScpDocument {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'DenyGivingUpADomain',
        Effect: 'Deny',
        Action: [
          'route53domains:DeleteDomain',
          'route53domains:DisableDomainAutoRenew',
          'route53domains:DisableDomainTransferLock',
          'route53domains:TransferDomain',
          'route53domains:TransferDomainToAnotherAwsAccount',
          'route53domains:UpdateDomainNameservers',
          'route53domains:UpdateDomainContact',
          'route53domains:RetrieveDomainAuthCode',
          'route53domains:DisassociateDelegationSignerFromDomain',
          'route53:DeleteHostedZone',
          'route53:DisableHostedZoneDNSSEC',
          'route53:DeactivateKeySigningKey',
          'route53:DeleteKeySigningKey',
        ],
        Resource: '*',
      },
      {
        Sid: 'DenyChangingTheAddressKey',
        Effect: 'Deny',
        Action: [
          'secretsmanager:DeleteSecret',
          'secretsmanager:PutSecretValue',
          'secretsmanager:UpdateSecret',
          'secretsmanager:UpdateSecretVersionStage',
          'secretsmanager:RotateSecret',
        ],
        Resource: ['arn:aws:secretsmanager:*:*:secret:autopilot/prod/job-mail-address-key-*'],
      },
    ],
  };
}

/** The document committed at infra/org/job-mail-domain.scp.json (prettier formats the file). */
export function jobMailDomainScpJson(): string {
  return `${JSON.stringify(jobMailDomainScp(), null, 2)}\n`;
}
