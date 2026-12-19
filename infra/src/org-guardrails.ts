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
