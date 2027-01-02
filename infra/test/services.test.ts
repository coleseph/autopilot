/**
 * T-702 part 3b: the services stack (api, web, workers, privacy-workers, admin, scanner).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  SECRET_ENV,
  plainEnvironment,
  secretEnvFor,
  serviceHosts,
} from '../src/constructs/service-env.js';
import { DB_LOGIN_BY_SERVICE, SECRETS_BY_SERVICE } from '../src/constructs/compute.js';
import { GMAIL_WORKERS_MIN_TASKS } from '../src/stacks/services-stack.js';
import { CRAWL_WORKERS_MAX_TASKS } from '../src/constructs/service-env.js';
// Deploy-time contract test: the infra package is not a runtime package and reads the apps' own boot
// validation (dependency-cruiser scans only apps/ and packages/).
/* eslint-disable no-restricted-imports */
import { loadBootConfig } from '../../apps/api/src/config.js';
import { loadConfig as loadAdminConfig } from '../../apps/admin/src/config.js';
import { loadWorkerConfig } from '../../apps/workers/src/runtime/config.js';
import { loadConfig as loadEnvConfig } from '../src/config.js';
import { SYSTEM_TEST_KEYS } from '../../packages/config/src/system-test.js';
/* eslint-enable no-restricted-imports */
import {
  allStacks,
  build,
  GMAIL_CONTEXT,
  RUNNER_CONTEXT,
  SERVICES_CONTEXT,
  TEST_CONTEXT,
} from './helpers.js';

const built = build(SERVICES_CONTEXT);
const services = built.stacks.dev.services;
if (services === undefined) throw new Error('services stack not built');
const t = Template.fromStack(services);
const platform = Template.fromStack(built.stacks.dev.platform);

type Container = {
  Name: string;
  Image: unknown;
  Environment?: { Name: string; Value: unknown }[];
  Secrets?: { Name: string }[];
  ReadonlyRootFilesystem?: boolean;
  User?: string;
};
type TaskDef = {
  Family: string;
  RuntimePlatform: { CpuArchitecture: string };
  ContainerDefinitions: Container[];
};

const taskDefs = (): TaskDef[] =>
  Object.values(t.findResources('AWS::ECS::TaskDefinition')).map(
    (r) => (r as { Properties: TaskDef }).Properties,
  );

describe('services stack', { timeout: 60_000 }, () => {
  it('G11: the privacy service runs as PrivacyWorkersTaskRole with WORKER_ROLE=privacy and the general service sets WORKER_ROLE=general', () => {
    const byFamily = (name: string): TaskDef & { TaskRoleArn: unknown } =>
      taskDefs().find((d) => d.Family === `autopilot-dev-${name}`) as TaskDef & {
        TaskRoleArn: unknown;
      };
    const roleOf = (name: string): string => JSON.stringify(byFamily(name).TaskRoleArn);
    const workerRole = (name: string): string | undefined =>
      byFamily(name).ContainerDefinitions[0]?.Environment?.find((e) => e.Name === 'WORKER_ROLE')
        ?.Value as string | undefined;
    expect(workerRole('privacy-workers')).toBe('privacy');
    expect(workerRole('workers')).toBe('general');
    // The two worker services never share a role, and each uses the role the platform stack made for it.
    expect(roleOf('privacy-workers')).toContain('PrivacyWorkers');
    expect(roleOf('workers')).not.toContain('PrivacyWorkers');
    expect(roleOf('workers')).toContain('Workers');
    // No other service sets WORKER_ROLE.
    for (const n of ['api', 'web', 'admin', 'scanner']) expect(workerRole(n), n).toBeUndefined();
  });

  it('CO-20: only the general workers know the audit export bucket and key', () => {
    const env = (name: string): Record<string, string> =>
      Object.fromEntries(
        (
          taskDefs().find((d) => d.Family === `autopilot-dev-${name}`)?.ContainerDefinitions[0]
            ?.Environment ?? []
        ).map((e) => [e.Name, String(e.Value)]),
      );
    expect(Object.keys(env('workers'))).toEqual(
      expect.arrayContaining(['AUDIT_EXPORT_BUCKET', 'KMS_AUDIT_EXPORT_KEY_ID']),
    );
    for (const n of ['privacy-workers', 'api', 'web', 'admin', 'scanner'])
      expect(
        Object.keys(env(n)).filter((k) => /AUDIT_EXPORT/.test(k)),
        n,
      ).toEqual([]);
  });

  it('T-702: prod general workers step between one and four tasks on the oldest outbox row; dev and the other services do not', () => {
    const prodBuilt = build({
      ...SERVICES_CONTEXT,
      prodDomain: 'example.test',
      prodAdminCertificateArn:
        'arn:aws:acm:us-east-1:222222222222:certificate/44444444-4444-4444-4444-444444444444',
      prodCertificateArn:
        'arn:aws:acm:us-east-1:222222222222:certificate/55555555-5555-5555-5555-555555555555',
      prodWorkosClientId: 'client_prod',
      prodWorkosStaffOrgId: 'org_prod',
      prodStaffEmailDomain: 'example.test',
    });
    const prodServices = prodBuilt.stacks.prod.services;
    if (prodServices === undefined) throw new Error('prod services stack not built');
    const prod = Template.fromStack(prodServices);
    const targets = Object.values(
      prod.findResources('AWS::ApplicationAutoScaling::ScalableTarget'),
    ).map(
      (r) =>
        (r as { Properties: { MinCapacity: number; MaxCapacity: number; ResourceId: unknown } })
          .Properties,
    );
    const workersTarget = targets.filter((x) => JSON.stringify(x.ResourceId).includes('workers'));
    // The privacy service's id also contains "workers"; the general one is the 1..4 target.
    expect(workersTarget.filter((x) => x.MinCapacity === 1 && x.MaxCapacity === 4)).toHaveLength(1);
    expect(targets.filter((x) => x.MaxCapacity === 4 && x.MinCapacity === 1)).toHaveLength(1);
    const policies = Object.values(
      prod.findResources('AWS::ApplicationAutoScaling::ScalingPolicy'),
    ).map(
      (r) =>
        (r as { Properties: { PolicyType: string; StepScalingPolicyConfiguration?: unknown } })
          .Properties,
    );
    const steps = policies
      .filter((x) => x.PolicyType === 'StepScaling')
      .map(
        (x) =>
          x.StepScalingPolicyConfiguration as { StepAdjustments: { ScalingAdjustment: number }[] },
      );
    expect(steps.map((x) => x.StepAdjustments[0]?.ScalingAdjustment).sort()).toEqual([
      -1, -1, 1, 2,
    ]);
    const alarms = Object.values(prod.findResources('AWS::CloudWatch::Alarm')).map(
      (r) =>
        (
          r as {
            Properties: {
              MetricName?: string;
              Threshold?: number;
              EvaluationPeriods: number;
              ComparisonOperator: string;
            };
          }
        ).Properties,
    );
    const out = alarms.find(
      (a) => a.MetricName === 'outbox.oldest_pending_seconds' && a.Threshold === 120,
    );
    const inn = alarms.find(
      (a) => a.MetricName === 'outbox.oldest_pending_seconds' && a.Threshold === 30,
    );
    expect(out).toMatchObject({
      EvaluationPeriods: 3,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'notBreaching',
    });
    // A dead snapshot must take the scale-in alarm to OK, not leave it in ALARM stepping the fleet down.
    expect(inn).toMatchObject({
      EvaluationPeriods: 15,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'notBreaching',
    });
    // dev keeps one task of each.
    expect(
      Object.keys(t.findResources('AWS::ApplicationAutoScaling::ScalableTarget')),
    ).toHaveLength(0);
  });

  it('is not built without the domain, certificates and WorkOS values', () => {
    expect(build(TEST_CONTEXT).stacks.dev.services).toBeUndefined();
  });

  it('runs seven services, one task definition each', () => {
    expect(Object.keys(t.findResources('AWS::ECS::Service'))).toHaveLength(7);
    expect(
      taskDefs()
        .map((d) => d.Family)
        .sort(),
    ).toEqual(
      ['api', 'web', 'workers', 'privacy-workers', 'crawl-workers', 'admin', 'scanner']
        .map((n) => `autopilot-dev-${n}`)
        .sort(),
    );
  });

  it('adds no IAM policy and no security group rule (the platform stack owns both)', () => {
    expect(Object.keys(t.findResources('AWS::IAM::Policy'))).toHaveLength(0);
    expect(Object.keys(t.findResources('AWS::EC2::SecurityGroupIngress'))).toHaveLength(0);
    expect(Object.keys(t.findResources('AWS::EC2::SecurityGroup'))).toHaveLength(0);
  });

  it('runs our images read-only as non-root, and only the scanner is amd64', () => {
    for (const def of taskDefs()) {
      const arch = def.RuntimePlatform.CpuArchitecture;
      const [c] = def.ContainerDefinitions;
      if (def.Family.endsWith('scanner')) {
        expect(arch).toBe('X86_64');
        continue;
      }
      expect(arch).toBe('ARM64');
      expect(c?.ReadonlyRootFilesystem).toBe(true);
      expect(c?.User).toBe('65532:65532');
    }
  });

  it('has Service Connect on api and scanner, circuit breaker rollback everywhere', () => {
    type Svc = {
      DeploymentConfiguration: {
        DeploymentCircuitBreaker: unknown;
        MinimumHealthyPercent: number;
      };
      ServiceConnectConfiguration?: { Services?: { ClientAliases: { DnsName: string }[] }[] };
    };
    const svcs = Object.values(t.findResources('AWS::ECS::Service')).map(
      (r) => (r as { Properties: Svc }).Properties,
    );
    for (const s of svcs) {
      expect(s.DeploymentConfiguration.DeploymentCircuitBreaker).toEqual({
        Enable: true,
        Rollback: true,
      });
      expect(s.DeploymentConfiguration.MinimumHealthyPercent).toBe(100);
    }
    const names = svcs.flatMap((s) =>
      (s.ServiceConnectConfiguration?.Services ?? []).map((x) => x.ClientAliases[0]?.DnsName),
    );
    expect(names.sort()).toEqual(['api.autopilot.internal', 'scanner.autopilot.internal']);
  });

  it('routes api and app hosts on the public listener and everything on the admin listener', () => {
    const hosts = serviceHosts('dev.example.test');
    const rules = JSON.stringify(t.findResources('AWS::ElasticLoadBalancingV2::ListenerRule'));
    expect(rules).toContain(hosts.api);
    expect(rules).toContain(hosts.app);
    expect(rules).toContain('/*');
  });

  it('T-716: clamd accepts every upload the policy allows, so no scan fails closed on size', () => {
    const src = readFileSync(join(__dirname, '../../packages/files/src/policy.ts'), 'utf8');
    const caps = [...src.matchAll(/maxBytes: (\d+) \* MiB/gu)].map((m) => Number(m[1]));
    const largest = Math.max(...caps);
    expect(largest).toBeGreaterThanOrEqual(50);
    const scanner = taskDefs().find((d) => d.Family.endsWith('scanner'));
    const env = Object.fromEntries(
      (
        (
          scanner?.ContainerDefinitions[0] as unknown as {
            Environment?: { Name: string; Value: string }[];
          }
        ).Environment ?? []
      ).map((e) => [e.Name, e.Value]),
    );
    for (const k of ['StreamMaxLength', 'MaxFileSize', 'MaxScanSize']) {
      const m = /^(\d+)M$/u.exec(env[`CLAMD_CONF_${k}`] ?? '');
      expect(m, k).not.toBeNull();
      expect(Number(m?.[1]), k).toBeGreaterThanOrEqual(largest);
    }
  });

  it('T-716: only the workers are told where clamd is', () => {
    const envOf = (name: string): string[] =>
      (
        (
          taskDefs().find((d) => d.Family === `autopilot-dev-${name}`)
            ?.ContainerDefinitions[0] as unknown as { Environment?: { Name: string }[] }
        ).Environment ?? []
      ).map((e) => e.Name);
    expect(envOf('workers')).toEqual(expect.arrayContaining(['CLAMD_HOST', 'CLAMD_PORT']));
    for (const other of ['api', 'web', 'privacy-workers', 'admin'])
      expect(envOf(other)).not.toContain('CLAMD_HOST');
  });

  it('keeps the scanner port plain TCP and its capabilities minimal', () => {
    const scanner = taskDefs().find((d) => d.Family.endsWith('scanner'));
    const c = scanner?.ContainerDefinitions[0] as unknown as {
      PortMappings: { ContainerPort: number; AppProtocol?: string }[];
      LinuxParameters: { Capabilities: { Add?: string[]; Drop: string[] } };
    };
    expect(c.PortMappings).toHaveLength(1);
    expect(c.PortMappings[0]?.ContainerPort).toBe(3310);
    // An http/http2 app protocol would put an HTTP codec in front of clamd's INSTREAM and fail every scan.
    expect(c.PortMappings[0]).not.toHaveProperty('AppProtocol');
    // Fargate accepts no added capability but SYS_PTRACE, so none may be added; drop the unused ones.
    expect(c.LinuxParameters.Capabilities.Add).toBeUndefined();
    expect([...c.LinuxParameters.Capabilities.Drop].sort()).toEqual([
      'AUDIT_WRITE',
      'MKNOD',
      'NET_BIND_SERVICE',
      'NET_RAW',
      'SETFCAP',
      'SETPCAP',
      'SYS_CHROOT',
    ]);
  });

  it('checks web targets on /healthz (not /readyz, which calls the API) and api on /readyz', () => {
    const paths = Object.values(t.findResources('AWS::ElasticLoadBalancingV2::TargetGroup')).map(
      (r) => (r as { Properties: { Port: number; HealthCheckPath: string } }).Properties,
    );
    expect(paths.find((p) => p.Port === 3000)?.HealthCheckPath).toBe('/healthz');
    expect(paths.find((p) => p.Port === 8080)?.HealthCheckPath).toBe('/readyz');
  });

  it('alarms when the scanner is not running', () => {
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'RunningTaskCount',
      Threshold: 1,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'breaching',
    });
  });

  it('exposes the scanner only to the workers on 3310 (platform stack)', () => {
    const ingress = Object.values(platform.findResources('AWS::EC2::SecurityGroupIngress')).map(
      (r) => (r as { Properties: { ToPort?: number; FromPort?: number } }).Properties,
    );
    const scanner = ingress.filter((i) => i.ToPort === 3310);
    expect(scanner).toHaveLength(1);
    for (const i of scanner) expect(i.FromPort).toBe(3310);
  });

  it('injects only secrets the service may read, and each is a JSON field', () => {
    const map: Record<string, string> = {
      api: 'api',
      workers: 'workers',
      privacyWorkers: 'privacyWorkers',
      admin: 'admin',
      web: 'web',
    };
    for (const [svc, key] of Object.entries(map)) {
      const allowed = new Set<string>(SECRETS_BY_SERVICE[key as 'api']);
      for (const f of SECRET_ENV[svc as 'api']) expect(allowed.has(f.secret)).toBe(true);
    }
  });

  it('never injects a PEM signing key, in any environment (T-890)', () => {
    const names = Object.values(SECRET_ENV).flatMap((l) => l.map((f) => f.name));
    expect(names).not.toContain('AUTH_SIGNING_KEY_PEM');
  });

  it('T-728: no task definition names a dev/test-only setting', () => {
    const devOnly = new Set<string>([...SYSTEM_TEST_KEYS, 'LOCAL_KMS_SEED', 'AUTH_DEV_EMAIL']);
    const named = taskDefs().flatMap((d) =>
      d.ContainerDefinitions.flatMap((c) => [
        ...(c.Environment ?? []).map((e) => e.Name),
        ...(c.Secrets ?? []).map((e) => e.Name),
      ]),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((n) => devOnly.has(n))).toEqual([]);
  });

  it('keeps secrets out of the plain environment', () => {
    const secretNames = new Set(Object.values(SECRET_ENV).flatMap((l) => l.map((f) => f.name)));
    for (const def of taskDefs()) {
      for (const c of def.ContainerDefinitions) {
        for (const e of c.Environment ?? []) expect(secretNames.has(e.Name)).toBe(false);
      }
    }
    expect(plainEnvironment).toBeTypeOf('function');
  });

  /**
   * The strongest check available without AWS: the environment each task would get (plain values plus
   * a placeholder for every injected secret field) must pass that process's own boot validation.
   */
  describe('boot configuration of each process accepts the deployed environment', () => {
    const config = loadEnvConfig('dev', (k) => SERVICES_CONTEXT[k]);
    const inputs = {
      config,
      hosts: serviceHosts('dev.example.test'),
      region: 'us-east-1',
      dbEndpoint: 'db.example.internal',
      dataKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/data',
      credentialsKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/creds',
      objectsKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/objects',
      importKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/import',
      resumeExtractFunction: 'autopilot-dev-resume-extract',
      documentsBucket: 'autopilot-dev-documents',
      quarantineBucket: 'autopilot-dev-quarantine',
      tracesBucket: 'autopilot-dev-traces',
      deletionLedgerBucket: 'autopilot-dev-ledger',
      auditExportBucket: 'autopilot-dev-audit-export',
      auditExportKeyArn: 'arn:aws:kms:us-east-1:111122223333:key/audit-export',
      breakerFunction: 'autopilot-dev-breaker',
      reviewerFunction: 'autopilot-dev-reviewer',
      dbAuditLogGroup: '/aws/rds/instance/x/postgresql',
      sharedCopiesKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/sharedcopies',
      notifyKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/notify',
      tokenSigning: {
        signingAlias: 'alias/autopilot/dev/token-signing-1',
        otherPublishedAliases: [] as string[],
      },
      kv: {
        endpoint: 'autopilot-dev-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
        cacheName: 'autopilot-dev-kv',
        apiUser: 'autopilot-dev-api',
        workersUser: 'autopilot-dev-workers',
      },
      version: 'abcdef123456',
    };
    const notify = {
      SES_FROM_ADDRESS: 'notify@mail.example.test',
      SES_CONFIGURATION_SET: 'autopilot-dev-notify',
      NOTIFY_EVENTS_QUEUE_URL:
        'https://sqs.us-east-1.amazonaws.com/111111111111/autopilot-dev-notify-events',
      NOTIFY_VAPID_SECRET_ID: 'autopilot/dev/notify-vapid',
    };
    const b64 = Buffer.alloc(32, 7).toString('base64');
    const distinct = (n: number): string => Buffer.alloc(32, n).toString('base64');
    const placeholder: Record<string, string> = {
      WORKOS_API_KEY: 'sk_test_' + 'a'.repeat(24),
      AUTH_GRANT_KEY: distinct(10),
      AUTH_CSRF_KEY: distinct(11),
      AUTH_CONTEXT_KEY: distinct(12),
      AUTH_REFRESH_PEPPER: distinct(13),
      AUTH_COUNTER_KEY: distinct(14),
      WORKOS_COOKIE_PASSWORD: b64,
      CONTACT_KEYS: `1:${b64}`,
      STRIPE_SECRET_KEY: 'rk_test_' + 'a'.repeat(24),
      STRIPE_WEBHOOK_SECRETS: 'whsec_' + 'a'.repeat(24),
      STRIPE_BILLING_HMAC_KEYS: `1:${b64}`,
      ANTHROPIC_API_KEY: 'sk-ant-' + 'a'.repeat(24),
      VOYAGE_API_KEY: 'pa-' + 'a'.repeat(24),
      SESSION_SECRET: b64,
      NOTIFY_KEYS: `1:${b64}`,
      EMAIL_FINGERPRINT_KEYS: `1:${b64}`,
      CLIENT_ASSERTION_KEYS: `1:${b64}`,
      KV_KEY_SECRET: distinct(20),
      CRAWL_KV_KEY_SECRET: distinct(21),
      GOOGLE_OAUTH_CLIENT_SECRET: 'g'.repeat(24),
    };
    const gmail = {
      clientId: 'client-123456.apps.googleusercontent.com',
      pushServiceAccount: 'push@autopilot-gmail.iam.gserviceaccount.com',
      pushTopic: 'projects/autopilot-gmail/topics/gmail-changes',
      pushSubscription: 'projects/autopilot-gmail/subscriptions/gmail-push',
    };
    const envOf = (
      svc: 'api' | 'workers' | 'privacyWorkers' | 'gmailWorkers' | 'crawlWorkers' | 'admin',
      withNotify = false,
      withGmail = false,
    ): Record<string, string> => {
      const secrets = Object.fromEntries(
        secretEnvFor(svc, { notify: withNotify, gmail: withGmail }).map((f) => [
          f.name,
          placeholder[f.name] ?? '',
        ]),
      );
      return {
        ...plainEnvironment(svc, {
          ...inputs,
          ...(withNotify ? { notify } : {}),
          ...(withGmail ? { gmail } : {}),
        }),
        ...secrets,
      };
    };
    it('api', () => {
      expect(() => loadBootConfig(envOf('api'))).not.toThrow();
    });
    it('api in prod: the environment a prod task gets boots, signing with KMS (T-890 AC 1)', () => {
      const prodConfig = loadEnvConfig(
        'prod',
        (key) =>
          ({
            ...SERVICES_CONTEXT,
            prodDomain: 'example.test',
            prodWorkosClientId: 'client_0123456789',
            prodMobileRedirectUris: 'none',
          })[key],
      );
      const env = {
        ...envOf('api'),
        ...plainEnvironment('api', {
          ...inputs,
          config: prodConfig,
          tokenSigning: {
            signingAlias: 'alias/autopilot/prod/token-signing-2',
            otherPublishedAliases: ['alias/autopilot/prod/token-signing-1'],
          },
        }),
        STRIPE_SECRET_KEY: 'rk_live_' + 'a'.repeat(24),
      };
      const api = loadBootConfig(env);
      expect(api.ENV).toBe('prod');
      expect(api.AUTH_SIGNING_KMS_KEY_ID).toBe('alias/autopilot/prod/token-signing-2');
      expect(api.AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS).toEqual([
        'alias/autopilot/prod/token-signing-1',
      ]);
    });
    it('T-810: only the API gets the shared KV store, over TLS as its own cache user', () => {
      const api = loadBootConfig(envOf('api'));
      expect(api.KV_URL).toBe(
        'rediss://autopilot-dev-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
      );
      expect(api.KV_USER).toBe('autopilot-dev-api');
      expect(api.KV_CACHE_NAME).toBe('autopilot-dev-kv');
      expect(secretEnvFor('api', { notify: false, gmail: false })).toContainEqual({
        secret: 'kv-key-secret',
        name: 'KV_KEY_SECRET',
      });
      for (const svc of ['workers', 'privacyWorkers', 'gmailWorkers', 'admin', 'web'] as const) {
        const names = secretEnvFor(svc, { notify: true, gmail: true }).map((f) => f.secret);
        expect(names, svc).not.toContain('kv-key-secret');
      }
      for (const svc of ['workers', 'privacyWorkers', 'admin'] as const)
        expect(Object.keys(envOf(svc)), svc).not.toContain('KV_URL');
    });
    it('T-810: only the general workers get the crawl store, over TLS as their own cache user', () => {
      const workers = loadWorkerConfig(envOf('workers'));
      expect(workers.CRAWL_KV_URL).toBe(
        'rediss://autopilot-dev-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
      );
      expect(workers.CRAWL_KV_USER).toBe('autopilot-dev-workers');
      expect(workers.CRAWL_KV_CACHE_NAME).toBe('autopilot-dev-kv');
      expect(workers.CRAWL_KV_KEY_SECRET).toBe(distinct(21));
      expect(secretEnvFor('workers', { notify: false, gmail: false })).toContainEqual({
        secret: 'crawl-key-secret',
        name: 'CRAWL_KV_KEY_SECRET',
      });
      // The workers never get the API's store or key, and nobody else gets the crawl store.
      expect(Object.keys(envOf('workers'))).not.toContain('KV_URL');
      expect(Object.keys(envOf('workers'))).not.toContain('KV_KEY_SECRET');
      for (const svc of ['api', 'privacyWorkers', 'gmailWorkers', 'admin', 'web'] as const) {
        const names = secretEnvFor(svc, { notify: true, gmail: true }).map((f) => f.secret);
        expect(names, svc).not.toContain('crawl-key-secret');
      }
      for (const svc of ['api', 'privacyWorkers', 'admin'] as const)
        expect(Object.keys(envOf(svc)), svc).not.toContain('CRAWL_KV_URL');
      expect(Object.keys(envOf('gmailWorkers', false, true))).not.toContain('CRAWL_KV_URL');
    });
    it('each worker role leases twice its most tasks in executor slots (T-702, CO-18)', () => {
      expect(envOf('workers').WORKER_MAX_SLOTS).toBe('8');
      expect(envOf('privacyWorkers').WORKER_MAX_SLOTS).toBe('2');
      expect(envOf('gmailWorkers', false, true).WORKER_MAX_SLOTS).toBe(
        String(2 * GMAIL_WORKERS_MIN_TASKS),
      );
      for (const svc of ['workers', 'privacyWorkers'] as const)
        expect(() => loadWorkerConfig(envOf(svc))).not.toThrow();
      expect(() => loadWorkerConfig(envOf('gmailWorkers', false, true))).not.toThrow();
    });
    it('T-759: the general workers boot with the runner launcher settings, and no other process gets them', () => {
      const autoRunner = {
        cluster: 'autopilot-dev',
        taskFamily: 'autopilot-dev-auto-runner',
        subnetsJson: JSON.stringify({
          greenhouse: ['subnet-0a1b2c3d4e5f60001'],
          lever: ['subnet-0a1b2c3d4e5f60002'],
          ashby: ['subnet-0a1b2c3d4e5f60003'],
        }),
        securityGroup: 'sg-0a1b2c3d4e5f60004',
        handoffBucket: 'autopilot-dev-runner-handoff',
        kmsKeyArn: 'arn:aws:kms:us-east-1:111111111111:key/secrets',
      };
      const withLane = { ...inputs, autoRunner };
      const names = (env: Record<string, string>): string[] =>
        Object.keys(env).filter((k) => k.startsWith('AUTO_RUNNER_'));
      const workers = { ...envOf('workers'), ...plainEnvironment('workers', withLane) };
      expect(names(workers)).toHaveLength(6);
      const cfg = loadWorkerConfig(workers);
      expect(cfg.AUTO_RUNNER_TASK_DEFINITION).toBe('autopilot-dev-auto-runner');
      // Where the lane is not deployed the workers carry none of it.
      expect(names(envOf('workers'))).toEqual([]);
      for (const svc of ['api', 'privacyWorkers', 'crawlWorkers', 'admin'] as const)
        expect(names(plainEnvironment(svc, withLane)), svc).toEqual([]);
    });
    it('each process connects as exactly its own database login (CO-18)', () => {
      const user = (env: Record<string, string>): string =>
        decodeURIComponent(new URL(env.DATABASE_URL ?? '').username);
      expect(user(envOf('api'))).toBe(DB_LOGIN_BY_SERVICE.api);
      expect(user(envOf('workers'))).toBe(DB_LOGIN_BY_SERVICE.workers);
      expect(user(envOf('privacyWorkers'))).toBe(DB_LOGIN_BY_SERVICE.privacyWorkers);
      expect(user(envOf('gmailWorkers', false, true))).toBe(DB_LOGIN_BY_SERVICE.gmailWorkers);
      expect(user(envOf('admin'))).toBe(DB_LOGIN_BY_SERVICE.admin);
    });
    it('T-950 AC 2: the crawl service boots the crawl role with the shared budget and its own login', () => {
      const crawl = loadWorkerConfig(envOf('crawlWorkers'));
      expect(crawl.WORKER_ROLE).toBe('crawl');
      expect(crawl.CRAWL_KV_URL).toBe(
        'rediss://autopilot-dev-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
      );
      expect(crawl.CRAWL_KV_USER).toBe('autopilot-dev-workers');
      expect(crawl.CRAWL_KV_KEY_SECRET).toBe(distinct(21));
      expect(envOf('crawlWorkers').WORKER_MAX_SLOTS).toBe(String(2 * CRAWL_WORKERS_MAX_TASKS));
      expect(DB_LOGIN_BY_SERVICE.crawlWorkers).toBe('autopilot_crawl_login');
      expect(decodeURIComponent(new URL(envOf('crawlWorkers').DATABASE_URL ?? '').username)).toBe(
        'autopilot_crawl_login',
      );
      // The only secret is the budget's key HMAC: no model, billing, Google, contact or notify key.
      expect(secretEnvFor('crawlWorkers', { notify: true, gmail: true })).toEqual([
        { secret: 'crawl-key-secret', name: 'CRAWL_KV_KEY_SECRET' },
      ]);
      expect(SECRETS_BY_SERVICE.crawlWorkers).toEqual(['crawl-key-secret']);
      // No bucket, key or function setting of any kind.
      const names = Object.keys(envOf('crawlWorkers'));
      for (const n of names) expect(n, n).not.toMatch(/^(KMS_|S3_|AUDIT_|CLAMD_|RESUME_|NOTIFY_)/u);
    });
    it('T-902: the API and the web get the same phone return links, and the web the app-link ids', () => {
      const link = 'https://app.dev.example.test/m/callback';
      const mobile = {
        ...inputs,
        config: {
          ...config,
          services: {
            ...config.services,
            mobileRedirectUris: link,
            mobileIosTeamId: 'ABCDE12345',
            mobileAndroidCertSha256: 'AB:CD',
          },
        },
      };
      const api = plainEnvironment('api', mobile);
      const web = plainEnvironment('web', mobile);
      expect(api.MOBILE_REDIRECT_URIS).toBe(link);
      expect(web.MOBILE_REDIRECT_URIS).toBe(link);
      expect(web.MOBILE_IOS_TEAM_ID).toBe('ABCDE12345');
      expect(web.MOBILE_ANDROID_CERT_SHA256).toBe('AB:CD');
      expect(api.MOBILE_IOS_TEAM_ID).toBeUndefined();
      expect(
        loadBootConfig({ ...envOf('api'), MOBILE_REDIRECT_URIS: link }).MOBILE_REDIRECT_URIS,
      ).toEqual([link]);
      // Unset context leaves both out: mobile stays off outside prod.
      expect(plainEnvironment('api', inputs).MOBILE_REDIRECT_URIS).toBeUndefined();
      expect(plainEnvironment('web', inputs).MOBILE_REDIRECT_URIS).toBeUndefined();
    });
    it('T-510: test for ASVS V3.7.2 web pins export download links to the bucket host the API signs for', () => {
      const web = plainEnvironment('web', inputs);
      const api = plainEnvironment('api', inputs);
      expect(web.EXPORTS_DOWNLOAD_HOST).toBe(
        `${api.S3_DOCUMENTS_BUCKET ?? ''}.s3.${inputs.region}.amazonaws.com`,
      );
    });
    it('workers (general)', () => {
      expect(() => loadWorkerConfig(envOf('workers'))).not.toThrow();
    });
    it('workers with the notification group set boot, and the group is all or nothing', () => {
      const env = envOf('workers', true);
      expect(() => loadWorkerConfig(env)).not.toThrow();
      for (const name of ['KMS_NOTIFY_KEY_ID', 'NOTIFY_KEYS', ...Object.keys(notify)])
        expect(env[name], name).toBeDefined();
      const without = envOf('workers');
      for (const name of ['KMS_NOTIFY_KEY_ID', 'NOTIFY_KEYS', ...Object.keys(notify)])
        expect(without[name], name).toBeUndefined();
    });
    it('workers outside prod get the recipient allow-list and ENV staging, prod gets neither list', () => {
      const dev = plainEnvironment('workers', { ...inputs, notify });
      expect(dev).toHaveProperty('NOTIFY_ALLOW_EMAILS');
      expect(dev).toHaveProperty('NOTIFY_ALLOW_USER_IDS');
      expect(dev.ENV).toBe('staging');
      expect(plainEnvironment('workers', inputs)).not.toHaveProperty('NOTIFY_ALLOW_EMAILS');
      const prod = { ...inputs, notify, config: { ...config, name: 'prod' as const } };
      const prodEnv = plainEnvironment('workers', prod);
      expect(prodEnv.ENV).toBe('prod');
      expect(prodEnv).not.toHaveProperty('NOTIFY_ALLOW_EMAILS');
    });
    it('workers get the federation settings only with the notify group, and boot with them (T-934)', () => {
      const fcm = {
        projectId: 'autopilot-dev',
        audience:
          '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/p/providers/w',
        serviceAccount: 'fcm-sender@autopilot-dev.iam.gserviceaccount.com',
      };
      const env = plainEnvironment('workers', { ...inputs, notify, fcm });
      expect(env.NOTIFY_FCM_PROJECT_ID).toBe(fcm.projectId);
      expect(env.NOTIFY_FCM_AUDIENCE).toBe(fcm.audience);
      expect(env.NOTIFY_FCM_SERVICE_ACCOUNT).toBe(fcm.serviceAccount);
      expect(plainEnvironment('workers', { ...inputs, fcm })).not.toHaveProperty(
        'NOTIFY_FCM_PROJECT_ID',
      );
      expect(plainEnvironment('api', { ...inputs, notify, fcm })).not.toHaveProperty(
        'NOTIFY_FCM_PROJECT_ID',
      );
    });
    it('api with notifications gets the notify key and the public VAPID key', () => {
      const vapid = 'B'.repeat(87);
      const env = plainEnvironment('api', { ...inputs, notify, vapidPublicKey: vapid });
      expect(env.KMS_NOTIFY_KEY_ID).toBe(inputs.notifyKeyArn);
      expect(env.VAPID_PUBLIC_KEY).toBe(vapid);
      expect(plainEnvironment('api', inputs).KMS_NOTIFY_KEY_ID).toBeUndefined();
    });
    it('api and gmail workers boot with the Gmail group set, and it is all or nothing (CO-18)', () => {
      const api = envOf('api', false, true);
      const gmailWorkers = envOf('gmailWorkers', false, true);
      expect(() => loadBootConfig(api)).not.toThrow();
      expect(() => loadWorkerConfig(gmailWorkers)).not.toThrow();
      expect(gmailWorkers.WORKER_ROLE).toBe('gmail');
      expect(api.GMAIL_REDIRECT_URI).toBe('https://api.dev.example.test/v1/inbox/gmail/callback');
      expect(api.GMAIL_PUSH_AUDIENCE).toBe('https://api.dev.example.test/v1/webhooks/gmail');
      expect(gmailWorkers.GMAIL_PUSH_TOPIC).toBe(gmail.pushTopic);
      expect(gmailWorkers.DATABASE_URL).toContain('autopilot_gmail_login@');
      for (const name of [
        'GOOGLE_OAUTH_CLIENT_ID',
        'GOOGLE_OAUTH_CLIENT_SECRET',
        'GMAIL_REDIRECT_URI',
      ]) {
        expect(api[name], name).toBeDefined();
        expect(gmailWorkers[name], name).toBeDefined();
      }
      // The gmail workers embed nothing: no Voyage key, no bucket, no other KMS key.
      expect(Object.keys(gmailWorkers).filter((k) => /^(VOYAGE_|S3_|KMS_)/u.test(k))).toEqual([
        'KMS_CREDENTIALS_KEY_ID',
      ]);
      // The general workers never get the Gmail group or the credentials key, configured or not.
      for (const withGmail of [false, true]) {
        const workers = envOf('workers', false, withGmail);
        expect(() => loadWorkerConfig(workers)).not.toThrow();
        expect(
          Object.keys(workers).filter((k) => /^(GMAIL_|GOOGLE_)|KMS_CREDENTIALS/u.test(k)),
        ).toEqual([]);
      }
      // Off: no variable of the group reaches the API, and the gmail workers are not built.
      const off = envOf('api');
      expect(Object.keys(off).filter((k) => /^(GMAIL_|GOOGLE_)/u.test(k))).toEqual([]);
      expect(() => plainEnvironment('gmailWorkers', inputs)).toThrow(/Gmail settings/);
      // The other services never see the Google client secret.
      for (const svc of ['workers', 'privacyWorkers', 'admin', 'web'] as const)
        expect(secretEnvFor(svc, { notify: true, gmail: true }).map((f) => f.name)).not.toContain(
          'GOOGLE_OAUTH_CLIENT_SECRET',
        );
    });
    it('workers (privacy)', () => {
      expect(() => loadWorkerConfig(envOf('privacyWorkers'))).not.toThrow();
    });
    it('admin', () => {
      expect(() => loadAdminConfig(envOf('admin'))).not.toThrow();
    });
  });
});

describe('Gmail wiring in the deployed task definitions', { timeout: 60_000 }, () => {
  const taskDefs = (tpl: Template): { Family: string; Container: string }[] =>
    Object.values(tpl.findResources('AWS::ECS::TaskDefinition')).map((r) => ({
      Family: (r as { Properties: { Family: string } }).Properties.Family,
      Container: JSON.stringify(r),
    }));
  const withGmail = build({
    ...SERVICES_CONTEXT,
    devGmailClientId: 'client-123456.apps.googleusercontent.com',
    devGmailPushServiceAccount: 'push@autopilot-gmail.iam.gserviceaccount.com',
    devGmailPushTopic: 'projects/autopilot-gmail/topics/gmail-changes',
    devGmailPushSubscription: 'projects/autopilot-gmail/subscriptions/gmail-push',
  }).stacks.dev.services;
  const onTemplate = Template.fromStack(withGmail as NonNullable<typeof withGmail>);
  it('only api and gmail workers get the Google client secret, and only when configured', () => {
    const on = taskDefs(onTemplate);
    const off = taskDefs(t);
    const holders = (defs: typeof on): string[] =>
      defs.filter((d) => d.Container.includes('GOOGLE_OAUTH_CLIENT_SECRET')).map((d) => d.Family);
    expect(holders(on).sort()).toEqual(['autopilot-dev-api', 'autopilot-dev-gmail-workers']);
    expect(holders(off)).toEqual([]);
  });

  it('CO-18: the gmail workers run only with Gmail configured, on the workers image, as role gmail', () => {
    const families = (tpl: Template) => taskDefs(tpl).map((d) => d.Family);
    expect(families(t)).not.toContain('autopilot-dev-gmail-workers');
    type Def = {
      Properties: {
        Family: string;
        TaskRoleArn: unknown;
        ContainerDefinitions: {
          Image: unknown;
          Environment?: { Name: string; Value: unknown }[];
        }[];
      };
    };
    const defs = Object.values(onTemplate.findResources('AWS::ECS::TaskDefinition')).map(
      (r) => (r as Def).Properties,
    );
    const of = (family: string) => defs.find((d) => d.Family === `autopilot-dev-${family}`);
    const def = of('gmail-workers');
    expect(def).toBeDefined();
    // The same workers image (one build, one scan), with its own task role.
    expect(JSON.stringify(def?.ContainerDefinitions[0]?.Image)).toBe(
      JSON.stringify(of('workers')?.ContainerDefinitions[0]?.Image),
    );
    expect(JSON.stringify(def?.TaskRoleArn)).toContain('GmailWorkers');
    expect(
      def?.ContainerDefinitions[0]?.Environment?.find((e) => e.Name === 'WORKER_ROLE')?.Value,
    ).toBe('gmail');
    onTemplate.hasResourceProperties('AWS::ECS::Service', {
      ServiceName: 'autopilot-dev-gmail-workers',
      DesiredCount: 1,
    });
  });

  it('CO-18: pages when fewer than one gmail worker task runs for five minutes', () => {
    onTemplate.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'RunningTaskCount',
      Threshold: 1,
      ComparisonOperator: 'LessThanThreshold',
      EvaluationPeriods: 5,
      DatapointsToAlarm: 5,
      TreatMissingData: 'breaching',
      Dimensions: Match.arrayWith([
        Match.objectLike({ Name: 'ServiceName', Value: Match.anyValue() }),
      ]),
      AlarmDescription: Match.stringLikeRegexp('gmail worker'),
    });
    expect(
      Object.values(t.findResources('AWS::CloudWatch::Alarm')).filter((a) =>
        JSON.stringify(a).includes('gmail worker'),
      ),
    ).toEqual([]);
  });
});

describe('stack size', { timeout: 60_000 }, () => {
  // CloudFormation refuses a stack over 500 resources. Warn at 450 so the split happens in a planned
  // change, not when a deploy fails (the platform stack hit the cap in #327 and #337).
  const WARN_AT = 450;
  const contexts = {
    plain: TEST_CONTEXT,
    services: SERVICES_CONTEXT,
    'runner and services': { ...RUNNER_CONTEXT, ...SERVICES_CONTEXT },
    // CO-18 added the gmail workers; the Auto lane's nested stack (T-409 follow-up) made room for them.
    'runner, services and gmail': { ...RUNNER_CONTEXT, ...SERVICES_CONTEXT, ...GMAIL_CONTEXT },
  };
  it.each(Object.entries(contexts))('%s: no stack is over 450 resources', (_name, context) => {
    for (const stack of allStacks(build(context))) {
      const count = Object.keys(
        (Template.fromStack(stack).toJSON() as { Resources: Record<string, unknown> }).Resources,
      ).length;
      expect(count, `${stack.stackName} has ${String(count)} resources`).toBeLessThanOrEqual(
        WARN_AT,
      );
    }
  });
});
