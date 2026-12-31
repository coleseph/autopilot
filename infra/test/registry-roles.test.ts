/**
 * T-702 part 3a: image registry, the new task roles, one database login per role, the migrate task.
 */
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  DB_LOGIN_BY_SERVICE,
  MIGRATOR_LOGIN,
  SECRETS_BY_SERVICE,
} from '../src/constructs/compute.js';
import { SECRET_ENV } from '../src/constructs/service-env.js';
import { IMAGE_NAMES, parseImageDigests } from '../src/constructs/registry.js';
import { asArray, build, GMAIL_CONTEXT, TEST_CONTEXT, TEST_IMAGES } from './helpers.js';

// With Gmail configured, so every task role, the gmail workers' included, is built (CO-18).
const built = build({ ...TEST_CONTEXT, ...GMAIL_CONTEXT });
const dev = Template.fromStack(built.stacks.dev.platform);
const prod = Template.fromStack(built.stacks.prod.platform);

type Statement = { Effect: string; Action?: string | string[]; Resource?: unknown };

function roleStatements(template: Template, role: string): Statement[] {
  const policies = template.findResources('AWS::IAM::Policy');
  return Object.entries(policies)
    .filter(([id]) => id.startsWith(`Compute${role}TaskRoleDefaultPolicy`))
    .flatMap(([, p]) =>
      asArray(
        (p as { Properties: { PolicyDocument: { Statement: Statement | Statement[] } } }).Properties
          .PolicyDocument.Statement,
      ),
    );
}

const allowedActions = (template: Template, role: string): string[] =>
  roleStatements(template, role)
    .filter((s) => s.Effect === 'Allow')
    .flatMap((s) => asArray(s.Action));

describe('image registry (T-702 section 4)', () => {
  it.each([dev, prod])('has one immutable, scanned, KMS-encrypted repository per image', (t) => {
    const repos = Object.values(t.findResources('AWS::ECR::Repository')).map(
      (r) => (r as { Properties: Record<string, unknown> }).Properties,
    );
    expect(repos.map((r) => r['RepositoryName']).sort()).toEqual(
      IMAGE_NAMES.map((n) => `autopilot/${n}`).sort(),
    );
    for (const r of repos) {
      expect(r['ImageTagMutability']).toBe('IMMUTABLE');
      expect(r['ImageScanningConfiguration']).toEqual({ ScanOnPush: true });
      expect((r['EncryptionConfiguration'] as { EncryptionType: string }).EncryptionType).toBe(
        'KMS',
      );
      const text = (r['LifecyclePolicy'] as { LifecyclePolicyText: string }).LifecyclePolicyText;
      const rules = (
        JSON.parse(text) as {
          rules: { selection: { tagStatus: string; countType: string; countNumber: number } }[];
        }
      ).rules.map((x) => x.selection);
      expect(rules).toContainEqual(
        expect.objectContaining({
          tagStatus: 'untagged',
          countType: 'sinceImagePushed',
          countNumber: 7,
        }),
      );
      expect(rules).toContainEqual(
        expect.objectContaining({ countType: 'imageCountMoreThan', countNumber: 30 }),
      );
    }
  });

  it('parses only digests: a tag, a short hash or a missing image is refused', () => {
    expect(parseImageDigests(JSON.stringify(TEST_IMAGES))).toEqual(TEST_IMAGES);
    expect(() => parseImageDigests(JSON.stringify({ ...TEST_IMAGES, api: 'latest' }))).toThrow(
      'images.api',
    );
    expect(() => parseImageDigests(JSON.stringify({ ...TEST_IMAGES, web: 'sha256:abc' }))).toThrow(
      'images.web',
    );
    const missing: Record<string, string> = { ...TEST_IMAGES };
    delete missing['clamav'];
    expect(() => parseImageDigests(JSON.stringify(missing))).toThrow('images.clamav');
    expect(() => build({ ...TEST_CONTEXT, images: '{"api":"latest"}' })).toThrow('sha256');
  });
});

describe('one database login per task role (T-702 section 6)', () => {
  const connectResources = (t: Template, role: string): string[] =>
    roleStatements(t, role)
      .filter((s) => asArray(s.Action).includes('rds-db:connect'))
      .map((s) => JSON.stringify(s.Resource));

  it.each([dev, prod])('each role may connect as exactly its own login', (t) => {
    const expected: [string, string][] = [
      ['Api', DB_LOGIN_BY_SERVICE.api],
      ['Workers', DB_LOGIN_BY_SERVICE.workers],
      ['PrivacyWorkers', DB_LOGIN_BY_SERVICE.privacyWorkers],
      ['GmailWorkers', DB_LOGIN_BY_SERVICE.gmailWorkers],
      ['Admin', DB_LOGIN_BY_SERVICE.admin],
      ['Migrate', MIGRATOR_LOGIN],
    ];
    for (const [role, login] of expected) {
      const res = connectResources(t, role);
      expect(res, role).toHaveLength(1);
      expect(res[0], role).toMatch(new RegExp(`/${login}"`));
    }
  });

  it('the logins are distinct, and the bare group role is never a connect target', () => {
    const logins = [...Object.values(DB_LOGIN_BY_SERVICE), MIGRATOR_LOGIN];
    expect(new Set(logins).size).toBe(logins.length);
    expect(JSON.stringify(dev.toJSON())).not.toMatch(/dbuser:[^"]*\/autopilot_app"/u);
  });

  it('web and the scanner have no AWS permission at all; admin has the database login only', () => {
    for (const t of [dev, prod]) {
      expect(allowedActions(t, 'Web')).toEqual([]);
      expect(allowedActions(t, 'Scanner')).toEqual([]);
      expect(allowedActions(t, 'Admin')).toEqual(['rds-db:connect']);
      // The migrator may only connect: no bucket, key or secret.
      expect(allowedActions(t, 'Migrate')).toEqual(['rds-db:connect']);
    }
  });

  it('the new roles keep the names the organization SCP exempts', () => {
    const names = Object.values(dev.findResources('AWS::IAM::Role')).map(
      (r) => (r as { Properties: { RoleName?: string } }).Properties.RoleName,
    );
    for (const s of ['web', 'admin', 'scanner', 'migrate'])
      expect(names).toContain(`autopilot-dev-${s}-task`);
  });
});

describe('secrets by service (T-702 5.1)', () => {
  it('web injects only the client-assertion key (T-802); the scanner none; admin only the staff sign-in and its session seal', () => {
    expect(SECRETS_BY_SERVICE.web).toEqual(['client-assertion-key']);
    expect(SECRETS_BY_SERVICE.scanner).toEqual([]);
    expect([...SECRETS_BY_SERVICE.admin].sort()).toEqual([
      'admin-session-secret',
      'invite-code-key',
      'workos-api-key',
    ]);
    for (const s of ['api', 'workers', 'privacyWorkers'] as const)
      expect(SECRETS_BY_SERVICE[s]).not.toContain('admin-session-secret');
  });
});

describe('client-assertion key (T-802 binding condition 1)', () => {
  it('is its own secret, readable by the web and API execution roles only', () => {
    const readers = (Object.keys(SECRETS_BY_SERVICE) as (keyof typeof SECRETS_BY_SERVICE)[]).filter(
      (s) => SECRETS_BY_SERVICE[s].includes('client-assertion-key'),
    );
    expect(readers.sort()).toEqual(['api', 'web']);
  });

  it('is injected as nothing but CLIENT_ASSERTION_KEYS, and no other field shares its secret', () => {
    for (const svc of ['api', 'web'] as const)
      expect(
        SECRET_ENV[svc].filter((f) => f.secret === 'client-assertion-key').map((f) => f.name),
      ).toEqual(['CLIENT_ASSERTION_KEYS']);
    for (const svc of ['workers', 'privacyWorkers', 'admin'] as const)
      expect(SECRET_ENV[svc].some((f) => f.secret === 'client-assertion-key')).toBe(false);
    for (const svc of ['api', 'web'] as const)
      for (const f of SECRET_ENV[svc])
        if (f.name === 'CLIENT_ASSERTION_KEYS') expect(f.secret).toBe('client-assertion-key');
  });
});

describe('web task reachability (T-802 review condition 2)', () => {
  it('the web security group takes ingress only from the load balancer group: the rightmost X-Forwarded-For entry is then the ALB', () => {
    const webSg = (v: unknown): boolean => JSON.stringify(v).includes('ComputeWebSg');
    const rules = Object.values(prod.findResources('AWS::EC2::SecurityGroupIngress')).map(
      (r) => (r as { Properties: Record<string, unknown> }).Properties,
    );
    const toWeb = rules.filter((p) => webSg(p.GroupId));
    expect(toWeb.length).toBeGreaterThan(0);
    for (const p of toWeb) {
      expect(p.CidrIp).toBeUndefined();
      expect(p.CidrIpv6).toBeUndefined();
      expect(JSON.stringify(p.SourceSecurityGroupId)).toContain('EdgeSg');
    }
    const sg = Object.entries(prod.findResources('AWS::EC2::SecurityGroup')).find(([id]) =>
      id.startsWith('ComputeWebSg'),
    )?.[1] as { Properties: { SecurityGroupIngress?: unknown } } | undefined;
    expect(sg?.Properties.SecurityGroupIngress).toBeUndefined();
  });
});

describe('database reachability (T-702 5.5)', () => {
  it('only the services that use Postgres can reach it: never web or the scanner', () => {
    const json = JSON.stringify(prod.toJSON());
    // Egress to Postgres is a standalone rule per source group; ingress names the same sources.
    const sources = Object.values(prod.findResources('AWS::EC2::SecurityGroupEgress'))
      .filter((r) => (r as { Properties: { ToPort?: number } }).Properties.ToPort === 5432)
      .map((r) => JSON.stringify((r as { Properties: { GroupId: unknown } }).Properties.GroupId))
      .join('\n');
    for (const sg of ['Api', 'Workers', 'PrivacyWorkers', 'Admin', 'MigrateSg'])
      expect(sources, sg).toContain(`Compute${sg.endsWith('Sg') ? sg : `${sg}Sg`}`);
    expect(sources).not.toContain('ComputeWebSg');
    expect(sources).not.toContain('ComputeScannerSg');
    expect(json).toContain('Postgres from the admin console');
    expect(json).toContain('Postgres from the migrate task');
  });
});

describe('migrate task definition (T-702 section 7)', () => {
  const defs = (t: Template): Record<string, { Properties: Record<string, unknown> }> =>
    t.findResources('AWS::ECS::TaskDefinition') as never;

  it.each([
    [dev, 'dev'],
    [prod, 'prod'],
  ] as const)('%#: runs the api image by digest as the migrator, locked down', (t, env) => {
    const all = Object.values(defs(t)).map((d) => d.Properties);
    const task = all.find((p) => p['Family'] === `autopilot-${env}-migrate`);
    expect(task).toBeDefined();
    const containers = (task?.['ContainerDefinitions'] ?? []) as Record<string, unknown>[];
    expect(containers).toHaveLength(1);
    const c = containers[0] ?? {};
    expect(JSON.stringify(c['Image'])).toContain(`@${TEST_IMAGES.api}`);
    expect(JSON.stringify(c['Image'])).toContain('Registryapi');
    expect(c['Command']).toEqual(['/app/migrate.js']);
    expect(c['User']).toBe('65532:65532');
    expect(c['ReadonlyRootFilesystem']).toBe(true);
    expect(
      (c['LinuxParameters'] as { Capabilities: { Drop: string[] } }).Capabilities.Drop,
    ).toEqual(['ALL']);
    const env_ = Object.fromEntries(
      (c['Environment'] as { Name: string; Value: unknown }[]).map((e) => [e.Name, e.Value]),
    );
    expect(env_['DB_IAM_AUTH']).toBe('1');
    expect(env_['AUTOPILOT_ENV']).toBe(env);
    expect(JSON.stringify(env_['DATABASE_URL'])).toContain(`${MIGRATOR_LOGIN}@`);
    // No password and no secret anywhere in the definition.
    expect(JSON.stringify(c)).not.toMatch(/postgres:\/\/[^@"]*:[^@"]*@/u);
    expect(c['Secrets']).toBeUndefined();
    expect(task?.['RuntimePlatform']).toMatchObject({ CpuArchitecture: 'ARM64' });
  });

  it('uses the migrate roles, not a service role', () => {
    dev.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Family: 'autopilot-dev-migrate',
      TaskRoleArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('ComputeMigrateTaskRole'), 'Arn'] },
      ExecutionRoleArn: {
        'Fn::GetAtt': [Match.stringLikeRegexp('ComputeMigrateExecutionRole'), 'Arn'],
      },
    });
  });

  it('without images the platform still synthesizes, with no migrate task definition', () => {
    const noImages: Record<string, string> = { ...TEST_CONTEXT };
    delete noImages['images'];
    const t = Template.fromStack(build(noImages).stacks.dev.platform);
    expect(
      Object.values(defs(t)).some((d) => d.Properties['Family'] === 'autopilot-dev-migrate'),
    ).toBe(false);
  });
});
