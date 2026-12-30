/**
 * `autopilot-cfn-exec`: what CloudFormation may do when CDK deploys these stacks (T-891, F-121).
 * The default bootstrap gives it AdministratorAccess; this replaces that. The committed
 * `infra/org/cfn-exec.policy.json` is generated from here (a test keeps the two equal), and another
 * test fails when a synthesized stack holds a resource whose service is not allowed
 * (`infra/test/cfn-exec-policy.test.ts`).
 *
 * Services are allowed whole (`ec2:*`): CloudFormation needs create, read, update and delete on
 * everything the stacks hold, and a list of single actions would break on the next CDK release.
 * IAM is the exception, limited by name to the roles and policies these stacks create.
 *
 * Known limit: this stops mistakes and the direct creation of users and access keys. It does not
 * contain a hostile template, which can give an `autopilot-*` role any inline policy and run code with
 * it. What protects the account is who can deploy: main only, and the reviewers on `prod`.
 */

const CFN_EXEC_POLICY_NAME = 'autopilot-cfn-exec';

/** One IAM service prefix per resource namespace the stacks may use (`AWS::<namespace>::...`). */
export const SERVICE_BY_NAMESPACE: Readonly<Record<string, string>> = {
  ACMPCA: 'acm-pca',
  ApplicationAutoScaling: 'application-autoscaling',
  Budgets: 'budgets',
  CloudFormation: 'cloudformation',
  CloudTrail: 'cloudtrail',
  CloudWatch: 'cloudwatch',
  DynamoDB: 'dynamodb',
  EC2: 'ec2',
  ECR: 'ecr',
  ECS: 'ecs',
  ElastiCache: 'elasticache',
  ElasticLoadBalancingV2: 'elasticloadbalancing',
  IAM: 'iam',
  KMS: 'kms',
  Lambda: 'lambda',
  Logs: 'logs',
  NetworkFirewall: 'network-firewall',
  RDS: 'rds',
  Route53: 'route53',
  Route53Resolver: 'route53resolver',
  S3: 's3',
  SES: 'ses',
  SNS: 'sns',
  SQS: 'sqs',
  SecretsManager: 'secretsmanager',
  Serverless: 'serverlessrepo',
  ServiceDiscovery: 'servicediscovery',
  WAFv2: 'wafv2',
};

/** `ssm` has no resource here, but templates read SSM parameters (bootstrap version, AMI ids). */
const EXTRA_SERVICES = ['ssm'] as const;

/** Role and policy names CDK gives these stacks' resources, and the ones the stacks fix. */
export const IAM_NAME_PREFIXES = ['Autopilot-', 'autopilot-'] as const;

const named = (kind: 'role' | 'policy' | 'instance-profile'): string[] =>
  IAM_NAME_PREFIXES.map((p) => `arn:aws:iam::*:${kind}/${p}*`);

const ownPolicy = `arn:aws:iam::*:policy/${CFN_EXEC_POLICY_NAME}`;

const ROLE_ACTIONS = [
  'iam:AttachRolePolicy',
  'iam:CreateRole',
  'iam:DeleteRole',
  'iam:DeleteRolePolicy',
  'iam:DetachRolePolicy',
  'iam:GetRole',
  'iam:GetRolePolicy',
  'iam:ListAttachedRolePolicies',
  'iam:ListRolePolicies',
  'iam:PassRole',
  'iam:PutRolePolicy',
  'iam:TagRole',
  'iam:UntagRole',
  'iam:UpdateAssumeRolePolicy',
  'iam:UpdateRole',
  'iam:UpdateRoleDescription',
];

const POLICY_AND_PROFILE_ACTIONS = [
  'iam:AddRoleToInstanceProfile',
  'iam:CreateInstanceProfile',
  'iam:CreatePolicy',
  'iam:CreatePolicyVersion',
  'iam:DeleteInstanceProfile',
  'iam:DeletePolicy',
  'iam:DeletePolicyVersion',
  'iam:GetInstanceProfile',
  'iam:GetPolicy',
  'iam:GetPolicyVersion',
  'iam:ListPolicyVersions',
  'iam:RemoveRoleFromInstanceProfile',
  'iam:TagInstanceProfile',
  'iam:TagPolicy',
  'iam:UntagInstanceProfile',
  'iam:UntagPolicy',
];

const OIDC_PROVIDER_ACTIONS = [
  'iam:AddClientIDToOpenIDConnectProvider',
  'iam:CreateOpenIDConnectProvider',
  'iam:DeleteOpenIDConnectProvider',
  'iam:GetOpenIDConnectProvider',
  'iam:RemoveClientIDFromOpenIDConnectProvider',
  'iam:TagOpenIDConnectProvider',
  'iam:UntagOpenIDConnectProvider',
  'iam:UpdateOpenIDConnectProviderThumbprint',
];

interface Statement {
  Sid: string;
  Effect: 'Allow' | 'Deny';
  Action: string[];
  Resource: string | string[];
  Condition?: { ArnEquals: Record<string, string[]> };
}

/** What stays refused even though an Allow above would reach it. */
const DENY_STATEMENTS: Statement[] = [
  {
    Sid: 'DenyUsersAndKeys',
    Effect: 'Deny',
    Action: ['iam:CreateUser', 'iam:CreateAccessKey', 'iam:CreateLoginProfile'],
    Resource: '*',
  },
  {
    // `autopilot-cfn-exec` matches the policy prefix above: without this it could widen itself.
    Sid: 'DenyChangingThisPolicy',
    Effect: 'Deny',
    Action: [
      'iam:CreatePolicyVersion',
      'iam:DeletePolicy',
      'iam:DeletePolicyVersion',
      'iam:SetDefaultPolicyVersion',
    ],
    Resource: ownPolicy,
  },
  {
    Sid: 'DenyAdminPolicyAttach',
    Effect: 'Deny',
    Action: ['iam:AttachRolePolicy'],
    Resource: '*',
    Condition: {
      ArnEquals: {
        'iam:PolicyARN': [
          'arn:aws:iam::aws:policy/AdministratorAccess',
          'arn:aws:iam::aws:policy/IAMFullAccess',
          'arn:aws:iam::aws:policy/PowerUserAccess',
        ],
      },
    },
  },
];

export function cfnExecPolicy(): { Version: string; Statement: Statement[] } {
  const services = [...new Set([...Object.values(SERVICE_BY_NAMESPACE), ...EXTRA_SERVICES])]
    .filter((s) => s !== 'iam')
    .sort();
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'StackServices',
        Effect: 'Allow',
        Action: services.map((s) => `${s}:*`),
        Resource: '*',
      },
      {
        Sid: 'AutopilotRoles',
        Effect: 'Allow',
        Action: ROLE_ACTIONS,
        Resource: named('role'),
      },
      {
        Sid: 'AutopilotPoliciesAndProfiles',
        Effect: 'Allow',
        Action: POLICY_AND_PROFILE_ACTIONS,
        Resource: [...named('policy'), ...named('instance-profile')],
      },
      {
        Sid: 'GithubOidcProvider',
        Effect: 'Allow',
        Action: OIDC_PROVIDER_ACTIONS,
        Resource: 'arn:aws:iam::*:oidc-provider/token.actions.githubusercontent.com',
      },
      {
        Sid: 'ServiceLinkedRoles',
        Effect: 'Allow',
        Action: ['iam:CreateServiceLinkedRole', 'iam:GetRole'],
        Resource: 'arn:aws:iam::*:role/aws-service-role/*',
      },
      ...DENY_STATEMENTS,
    ],
  };
}

/** The document committed at infra/org/cfn-exec.policy.json (prettier formats the file). */
export function cfnExecPolicyJson(): string {
  return `${JSON.stringify(cfnExecPolicy(), null, 2)}\n`;
}
