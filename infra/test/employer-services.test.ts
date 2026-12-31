/**
 * T-965 part 5: the employer web and API services. They exist only where the employer product is
 * configured, the employer API has no public route and no candidate credential, and each process
 * boots with exactly the environment the stack gives it.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { KV_EMPLOYER_ACCESS_STRING } from '../src/constructs/cache.js';
import { EMPLOYER_WORKER_LOGINS, SECRETS_BY_SERVICE } from '../src/constructs/compute.js';
import { EMPLOYER_SIGN_IN_LIMIT } from '../src/constructs/edge.js';
import { SECRET_ENV, plainEnvironment, serviceHosts } from '../src/constructs/service-env.js';
import { loadConfig } from '../src/config.js';
// Deploy-time contract test, as services.test.ts: the apps' own boot validation.
/* eslint-disable no-restricted-imports */
import { loadEmployerBootConfig } from '../../apps/api/src/employer/config.js';
import { assertionBootProblem } from '../../apps/employer/src/lib/client-assertion-keys.js';
import { loadEmployerWorkerConfig } from '../../apps/workers/src/employer-worker/config.js';
/* eslint-enable no-restricted-imports */
import { build, SERVICES_CONTEXT, type CfnResource, allResources } from './helpers.js';

const EMPLOYER_CONTEXT: Record<string, string> = {
  ...SERVICES_CONTEXT,
  devEmployerWorkosClientId: 'client_employer01',
};

const built = build(EMPLOYER_CONTEXT);
const servicesStack = built.stacks.dev.services;
if (servicesStack === undefined) throw new Error('services stack not built');
const services = Template.fromStack(servicesStack);
const platform = allResources(built.stacks.dev.platform);

type Container = {
  Image: unknown;
  Command?: string[];
  Environment?: { Name: string; Value: unknown }[];
  Secrets?: { Name: string; ValueFrom: unknown }[];
};
type TaskDef = { Family: string; ContainerDefinitions: Container[]; TaskRoleArn: unknown };

const taskDef = (family: string): TaskDef => {
  const all = Object.values(services.findResources('AWS::ECS::TaskDefinition')).map(
    (r) => (r as { Properties: TaskDef }).Properties,
  );
  const found = all.find((d) => d.Family === `autopilot-dev-${family}`);
  if (found === undefined) throw new Error(`no task definition ${family}`);
  return found;
};
const container = (family: string): Container => {
  const c = taskDef(family).ContainerDefinitions[0];
  if (c === undefined) throw new Error(`no container in ${family}`);
  return c;
};
const byType = (type: string): [string, CfnResource][] =>
  platform.filter(([, r]) => r.Type === type);
const json = (v: unknown): string => JSON.stringify(v);

describe('T-965 part 5: employer services', { timeout: 120_000 }, () => {
  it('are not built where the employer product is not configured', () => {
    const plain = build(SERVICES_CONTEXT);
    const s = plain.stacks.dev.services;
    if (s === undefined) throw new Error('services stack not built');
    const families = Object.values(
      Template.fromStack(s).findResources('AWS::ECS::TaskDefinition'),
    ).map((r) => (r as { Properties: TaskDef }).Properties.Family);
    expect(families.filter((f) => f.includes('employer'))).toEqual([]);
    const users = allResources(plain.stacks.dev.platform).filter(
      ([, r]) => r.Type === 'AWS::ElastiCache::User',
    );
    expect(json(users)).not.toContain('employer');
  });

  it('run the api image as employer.js and the employer image as the employer web', () => {
    expect(container('employer-api').Command).toEqual(['/app/employer.js']);
    expect(json(container('employer-api').Image)).toContain('Registryapi');
    expect(json(container('employer-api').Image)).toContain(`@sha256:${'a'.repeat(64)}`);
    expect(json(container('employer-web').Image)).toContain('Registryemployer');
    expect(json(container('employer-web').Image)).toContain(`@sha256:${'7'.repeat(64)}`);
    expect(container('employer-web').Command).toBeUndefined();
  });

  it('T-965 AC 1: the employer API connects as the employer login and holds no candidate credential', () => {
    type Statement = { Effect: string; Sid?: string };
    const allows = byType('AWS::IAM::Policy')
      .filter(([id]) => id.includes('EmployerApiTaskRole'))
      .flatMap(
        ([, r]) =>
          (r.Properties as { PolicyDocument: { Statement: Statement[] } }).PolicyDocument.Statement,
      )
      .filter((st) => st.Effect === 'Allow');
    expect(allows.map((st) => st.Sid).sort()).toEqual(['KvConnect', 'RdsIamAuth']);
    const text = json(allows);
    expect(text).toContain('dbuser:');
    expect(text).toContain('/autopilot_employer_login');
    expect(text).not.toMatch(/autopilot_(app|worker|privacy|support|gmail)_login/u);
    expect(text).toContain(':user:autopilot-dev-employer');
    for (const forbidden of ['s3:', 'kms:Decrypt', 'kms:GenerateDataKey', 'lambda:'])
      expect(text, forbidden).not.toContain(forbidden);
    expect(SECRETS_BY_SERVICE.employerApi).toEqual([
      'employer-auth-keys',
      'employer-client-assertion-key',
    ]);
    expect(SECRETS_BY_SERVICE.employerWeb).toEqual(['employer-client-assertion-key']);
    const injected = (container('employer-api').Secrets ?? []).map((s) => json(s.ValueFrom));
    expect(injected.length).toBe(SECRET_ENV.employerApi.length);
    for (const v of injected) expect(v).toMatch(/Secretsemployer(authkeys|clientassertionkey)/u);
    for (const svc of ['employerApi', 'employerWeb'] as const)
      for (const f of SECRET_ENV[svc]) expect(SECRETS_BY_SERVICE[svc]).toContain(f.secret);
  });

  it('T-968: the employer worker runs the workers image with its two logins and nothing else', () => {
    const c = container('employer-worker');
    expect(c.Command).toEqual(['/app/employer.js']);
    expect(json(c.Image)).toContain('Registryworkers');
    // It fetches pages of claimed domains, so it holds no secret, bucket, key or cache.
    expect(c.Secrets ?? []).toEqual([]);
    expect(SECRETS_BY_SERVICE.employerWorker).toEqual([]);
    const allows = byType('AWS::IAM::Policy')
      .filter(([id]) => id.includes('EmployerWorkerTaskRole'))
      .flatMap(
        ([, r]) =>
          (r.Properties as { PolicyDocument: { Statement: { Effect: string; Action: unknown }[] } })
            .PolicyDocument.Statement,
      )
      .filter((st) => st.Effect === 'Allow');
    expect(allows.map((st) => st.Action)).toEqual(['rds-db:connect']);
    const logins = json(allows).match(/autopilot_\w+_login/gu);
    expect(logins).toEqual(Object.values(EMPLOYER_WORKER_LOGINS));
    const ingress = byType('AWS::EC2::SecurityGroupIngress').filter(([, r]) =>
      json(r.Properties?.['GroupId']).includes('EmployerWorkerSg'),
    );
    expect(ingress).toEqual([]);
    expect(json(services.findResources('AWS::CloudWatch::Alarm'))).toContain('EmployerWorkerDown');
  });

  it('T-965 AC 2: the employer API has no public route; employers.<domain> goes to the employer web', () => {
    const rules = Object.values(
      services.findResources('AWS::ElasticLoadBalancingV2::ListenerRule'),
    );
    const employerRule = rules.find((r) => json(r).includes('employers.dev.example.test'));
    expect(employerRule).toBeDefined();
    expect(json(employerRule)).toContain('EmployerWebTargets');
    for (const r of rules) expect(json(r)).not.toMatch(/EmployerApi/u);
    const groups = Object.entries(
      services.findResources('AWS::ElasticLoadBalancingV2::TargetGroup'),
    );
    expect(groups.map(([id]) => id).filter((id) => id.includes('Employer'))).toEqual([
      expect.stringContaining('EmployerWebTargets') as unknown as string,
    ]);
  });

  it('reach the employer API only from the employer web, and the database only from the API', () => {
    const ingress = byType('AWS::EC2::SecurityGroupIngress').map(
      ([id, r]) => [id, json(r)] as const,
    );
    const toEmployerApi = ingress.filter(
      ([, r]) => r.includes('"FromPort":8090') && r.includes('EmployerApiSg'),
    );
    expect(toEmployerApi.length).toBeGreaterThan(0);
    for (const [, r] of toEmployerApi) expect(r).toContain('EmployerWebSg');
    const postgres = ingress.filter(([, r]) => r.includes('"FromPort":5432'));
    expect(postgres.some(([, r]) => r.includes('EmployerApiSg'))).toBe(true);
    expect(postgres.some(([, r]) => r.includes('EmployerWebSg'))).toBe(false);
    const valkey = ingress.filter(([, r]) => r.includes('"FromPort":6379'));
    expect(valkey.some(([, r]) => r.includes('EmployerWebSg'))).toBe(false);
    // No candidate service has a route to the employer API, and the employer web none to the API.
    const egress = byType('AWS::EC2::SecurityGroupEgress').map(([, r]) => json(r));
    for (const e of egress.filter(
      (r) => r.includes('"FromPort":8090') && r.includes('EmployerApiSg'),
    ))
      expect(e).toContain('EmployerWebSg');
    for (const e of egress.filter(
      (r) => r.includes('EmployerWebSg') && r.includes('"FromPort":8080'),
    ))
      throw new Error(`employer web reaches the API: ${e}`);
  });

  it('T-965: every service that Postgres lets in has a way out to it', () => {
    // Security groups close both directions: a missing egress rule is a deploy that never gets healthy.
    const port = (r: string) => r.includes('"FromPort":5432');
    const sgOf = (v: unknown) => /Compute(\w+?Sg)[0-9A-F]{8}/u.exec(json(v))?.[1];
    const side = (type: string, key: string) =>
      byType(type)
        .filter(([, r]) => port(json(r)))
        .map(([, r]) => sgOf(r.Properties?.[key]))
        .filter((name) => name !== undefined)
        .sort();
    const letIn = side('AWS::EC2::SecurityGroupIngress', 'SourceSecurityGroupId');
    expect(letIn).toContain('EmployerApiSg');
    expect(side('AWS::EC2::SecurityGroupEgress', 'GroupId')).toEqual(letIn);
  });

  it('give the employer API its own cache user on emp: keys only', () => {
    const users = byType('AWS::ElastiCache::User').map(([, r]) => r.Properties ?? {});
    const employer = users.find((u) => u['UserId'] === 'autopilot-dev-employer');
    expect(employer?.['AccessString']).toBe(KV_EMPLOYER_ACCESS_STRING);
    expect(KV_EMPLOYER_ACCESS_STRING).toMatch(/^on ~emp:\* resetchannels -@all /u);
  });

  it('rate-limit employer sign-in per IP at the edge', () => {
    const acl = byType('AWS::WAFv2::WebACL')
      .map(([, r]) => json(r))
      .join('');
    expect(acl).toContain('EmployerSignInPerIp');
    expect(acl).toContain('employers.dev.example.test');
    expect(acl).toContain(`"Limit":${String(EMPLOYER_SIGN_IN_LIMIT)}`);
  });

  describe('each process boots with the environment the stack gives it', () => {
    const config = loadConfig('dev', (k) => EMPLOYER_CONTEXT[k]);
    const inputs = {
      config,
      hosts: serviceHosts('dev.example.test'),
      region: 'us-east-1',
      dbEndpoint: 'db.example.internal',
      dataKeyArn: 'k',
      credentialsKeyArn: 'k',
      objectsKeyArn: 'k',
      importKeyArn: 'k',
      sharedCopiesKeyArn: 'k',
      resumeExtractFunction: 'f',
      documentsBucket: 'b',
      quarantineBucket: 'b',
      tracesBucket: 'b',
      deletionLedgerBucket: 'b',
      auditExportBucket: 'b',
      auditExportKeyArn: 'k',
      breakerFunction: 'f',
      reviewerFunction: 'f',
      dbAuditLogGroup: 'g',
      notifyKeyArn: 'k',
      tokenSigning: { signingAlias: 'alias/k', otherPublishedAliases: [] },
      kv: {
        endpoint: 'autopilot-dev-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
        cacheName: 'autopilot-dev-kv',
        apiUser: 'autopilot-dev-api',
        workersUser: 'autopilot-dev-workers',
        employerUser: 'autopilot-dev-employer',
      },
      version: 'abcdef123456',
    };
    const key = (n: number) => Buffer.alloc(32, n).toString('base64');
    const placeholder: Record<string, string> = {
      EMPLOYER_WORKOS_API_KEY: 'sk_test_' + 'a'.repeat(24),
      EMPLOYER_AUTH_KEY: key(30),
      EMPLOYER_WORKOS_COOKIE_PASSWORD: key(31),
      KV_KEY_SECRET: key(32),
      EMPLOYER_CLIENT_ASSERTION_KEYS: `1:${key(33)}`,
    };
    const envOf = (
      svc: 'employerApi' | 'employerWeb' | 'employerWorker',
    ): Record<string, string> => ({
      ...plainEnvironment(svc, inputs),
      ...Object.fromEntries(SECRET_ENV[svc].map((f) => [f.name, placeholder[f.name] ?? ''])),
    });

    it('employer API, as deployed (ENV staging: IAM database, shared store, WorkOS)', () => {
      const cfg = loadEmployerBootConfig(envOf('employerApi'));
      expect(cfg.ENV).toBe('staging');
      expect(cfg.DB_IAM_AUTH).toBe('1');
      expect(cfg.KV_USER).toBe('autopilot-dev-employer');
      expect(cfg.EMPLOYER_WEB_ORIGIN).toBe('https://employers.dev.example.test');
      expect(cfg.EMPLOYER_WORKOS_CLIENT_ID).toBe('client_employer01');
      expect(new URL(cfg.DATABASE_URL).username).toBe('autopilot_employer_login');
    });

    it('T-968: employer worker, with listing off until a candidate can apply in the app (T-969)', () => {
      const cfg = loadEmployerWorkerConfig(envOf('employerWorker'));
      expect(cfg.ENV).toBe('staging');
      expect(cfg.DB_IAM_AUTH).toBe('1');
      expect(cfg.HEALTH_PORT).toBe(8081);
      expect(cfg.WEB_ORIGIN).toBe('https://app.dev.example.test');
      expect(cfg.EMPLOYER_LISTING).toBeUndefined();
    });

    it('employer web, with its assertion key and the employer API inside the cluster', () => {
      const env = envOf('employerWeb');
      expect(assertionBootProblem(env)).toBeNull();
      expect(env['EMPLOYER_API_INTERNAL_ORIGIN']).toBe(
        'http://employer-api.autopilot.internal:8090',
      );
      expect(
        Object.keys(env).some((k) => /^(CLIENT_ASSERTION_KEYS|API_INTERNAL_ORIGIN)$/u.test(k)),
      ).toBe(false);
    });
  });

  it('T-965 D3: refuses an employer WorkOS client that is the candidate one, or malformed', () => {
    const ctx = (id: string) => (k: string) =>
      ({
        ...SERVICES_CONTEXT,
        devWorkosClientId: 'client_shared01',
        devEmployerWorkosClientId: id,
      })[k];
    expect(() => loadConfig('dev', ctx('client_shared01'))).toThrow(/its own WorkOS client/u);
    expect(() => loadConfig('dev', ctx('nope'))).toThrow(/client_<id>/u);
  });
});
