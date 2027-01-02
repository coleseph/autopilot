import { CfnOutput, NestedStack, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import type * as iam from 'aws-cdk-lib/aws-iam';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { Audit } from '../constructs/audit.js';
import { BudgetAlarms } from '../constructs/budget.js';
import { Bastion } from '../constructs/bastion.js';
import { Breakglass } from '../constructs/breakglass.js';
import { AdminEndpoint } from '../constructs/admin-endpoint.js';
import { Cache } from '../constructs/cache.js';
import { Compute, MIGRATOR_LOGIN } from '../constructs/compute.js';
import { Database } from '../constructs/database.js';
import { Edge } from '../constructs/edge.js';
import {
  DECRYPT_ALARM_PER_HOUR,
  DENIED_DECRYPT_PER_HOUR,
  KeyUseAlarm,
} from '../constructs/key-use-alarm.js';
import { Keys } from '../constructs/keys.js';
import { Registry, type ImageDigests } from '../constructs/registry.js';
import { Network } from '../constructs/network.js';
import { AutoRunner } from '../constructs/auto-runner.js';
import { AttemptApiEndpoint } from '../constructs/attempt-api-endpoint.js';
import { RUNNER_NETWORK_CIDR, RunnerNetwork } from '../constructs/runner-network.js';
import { ResumeSandbox } from '../constructs/resume-sandbox.js';
import { deployRoleName, migrateFamily } from '../names.js';
import { Observability } from '../constructs/observability.js';
import { AppSecrets } from '../constructs/secrets.js';
import { ServiceConnectTls } from '../constructs/service-connect-tls.js';
import { Storage } from '../constructs/storage.js';

export interface PlatformStackProps extends StackProps {
  readonly config: EnvConfig;
  /**
   * Digests of the images to deploy (the `images` context). Without them the platform stack still
   * synthesizes, but has no migrate task definition: a deploy always passes them.
   */
  readonly images?: ImageDigests | undefined;
  /** The next environment in the promotion order, once its account is configured. */
  readonly promoteTo?: { readonly env: string; readonly account: string } | undefined;
}

/** Everything one environment needs: network, data, storage, compute, edge and cost alarms. */
export class PlatformStack extends Stack {
  public readonly keys: Keys;
  public readonly network: Network;
  public readonly storage: Storage;
  public readonly database: Database;
  public readonly compute: Compute;
  public readonly edge: Edge;
  public readonly registry: Registry;
  public readonly breakglass: Breakglass;
  /** Service Connect TLS for the workers to clamd link (ASVS V12.3.3). */
  public readonly serviceConnectTls: ServiceConnectTls;
  public readonly serviceConnectTlsStack: NestedStack;
  /** The Auto lane's runner network, attempt API and runner; set only where the lane is deployed. */
  public autoLaneStack: NestedStack | undefined;
  public readonly adminEndpoint: AdminEndpoint | undefined;
  public readonly attemptApi: AttemptApiEndpoint | undefined;
  /** T-759: the runner and its network, where the lane is deployed (the launcher's settings). */
  public autoRunner: { readonly runner: AutoRunner; readonly network: RunnerNetwork } | undefined;
  public readonly cache: Cache;
  /** The no-egress resume extractor (T-203); the general workers invoke it. */
  public readonly resumeSandbox: ResumeSandbox;
  public readonly appSecrets: AppSecrets;
  public readonly alarmTopic: sns.ITopic;
  /** The CloudWatch Logs copy of the account trail (the mail stack's secret-read alarm watches it). */
  public readonly trailLogGroup: logs.ILogGroup;
  public readonly migrateTask: ecs.FargateTaskDefinition | undefined;
  private readonly fixedAzs: string[];

  constructor(scope: Construct, id: string, props: PlatformStackProps) {
    super(scope, id, props);
    const { config } = props;
    this.fixedAzs = config.availabilityZones;
    const retainData = config.retainData;

    this.keys = new Keys(this, 'Keys', { envName: config.name, retainData });
    this.network = new Network(this, 'Network', { config, logKey: this.keys.telemetry });
    const { vpc } = this.network;

    this.storage = new Storage(this, 'Storage', {
      envName: config.name,
      logLock: config.logLock,
      objectKey: this.keys.objects,
      logKey: this.keys.telemetry,
      auditKey: this.keys.auditExport,
      retainData,
    });
    const audit = new Audit(this, 'Audit', {
      envName: config.name,
      retainData,
      logArchive: this.storage.logArchive,
      key: this.keys.telemetry,
      dataBuckets: [
        this.storage.documents,
        this.storage.quarantine,
        this.storage.traces,
        this.storage.practiceAudio,
        this.storage.deletionLedger,
        this.storage.auditExport,
        this.storage.compliance,
      ],
    });
    const secrets = new AppSecrets(this, 'Secrets', {
      envName: config.name,
      key: this.keys.secrets,
      retainData,
    });

    this.appSecrets = secrets;
    this.database = new Database(this, 'Database', {
      config,
      vpc,
      storageKey: this.keys.data,
      secretKey: this.keys.secrets,
    });

    this.compute = new Compute(this, 'Compute', {
      config,
      vpc,
      keys: this.keys,
      buckets: this.storage,
      appSecrets: secrets.secrets,
      logBuckets: [this.storage.accessLogs, this.storage.albLogs, this.storage.logArchive],
      dbInstanceResourceId: this.database.instance.instanceResourceId ?? '',
    });
    this.database.allowFrom(this.compute.securityGroups.api, 'Postgres from API tasks');
    this.database.allowFrom(this.compute.securityGroups.workers, 'Postgres from workers');
    this.database.allowFrom(
      this.compute.securityGroups.privacyWorkers,
      'Postgres from privacy workers',
    );
    const gmailSg = this.compute.securityGroups.gmailWorkers;
    if (gmailSg !== undefined) this.database.allowFrom(gmailSg, 'Postgres from gmail workers');
    this.database.allowFrom(
      this.compute.securityGroups.crawlWorkers,
      'Postgres from crawl workers',
    );
    this.database.allowFrom(this.compute.securityGroups.admin, 'Postgres from the admin console');
    // T-965 part 5: the employer API connects as the employer login; the employer web never does.
    const employerApiSg = this.compute.securityGroups.employerApi;
    if (employerApiSg !== undefined)
      this.database.allowFrom(employerApiSg, 'Postgres from the employer API');
    const employerWorkerSg = this.compute.securityGroups.employerWorker;
    if (employerWorkerSg !== undefined)
      this.database.allowFrom(employerWorkerSg, 'Postgres from the employer worker');
    this.database.allowFrom(this.compute.migrate.securityGroup, 'Postgres from the migrate task');
    // Only the services that use the database get a route to it: never web or the scanner.
    const { securityGroups: sgs } = this.compute;
    for (const sg of [
      sgs.api,
      sgs.workers,
      sgs.privacyWorkers,
      ...(sgs.gmailWorkers === undefined ? [] : [sgs.gmailWorkers]),
      sgs.crawlWorkers,
      sgs.admin,
      ...(sgs.employerApi === undefined ? [] : [sgs.employerApi]),
      ...(sgs.employerWorker === undefined ? [] : [sgs.employerWorker]),
      this.compute.migrate.securityGroup,
    ]) {
      sg.addEgressRule(this.database.securityGroup, ec2.Port.tcp(5432), 'Postgres');
    }

    this.registry = new Registry(this, 'Registry', {
      envName: config.name,
      key: this.keys.objects,
      retainData,
    });
    if (props.promoteTo !== undefined)
      this.registry.allowPromotionTo(props.promoteTo.account, deployRoleName(props.promoteTo.env));
    this.migrateTask =
      props.images === undefined ? undefined : this.createMigrateTask(props.images, config.name);

    // Shared auth state and rate limits (T-709, ADR-0027) and the crawl budget (T-714). Each role
    // connects by IAM as its own cache user: the API on `ap:` keys, the workers on `crawl:` keys.
    // The privacy workers do not connect.
    const cache = new Cache(this, 'Cache', { config, vpc, key: this.keys.cache });
    this.cache = cache;
    cache.allowFrom(this.compute.securityGroups.api, 'Valkey from API tasks');
    cache.grantConnect(this.compute.taskRoles.api, 'api');
    cache.allowFrom(this.compute.securityGroups.workers, 'Valkey from worker tasks (crawl budget)');
    cache.grantConnect(this.compute.taskRoles.workers, 'workers');
    // T-950: the crawl fleet takes the same cache user (`crawl:` keys), so every lane of every task
    // spends one budget per host. It has no other cache access.
    cache.allowFrom(this.compute.securityGroups.crawlWorkers, 'Valkey from crawl tasks (budget)');
    cache.grantConnect(this.compute.taskRoles.crawlWorkers, 'workers');
    const employerApiRole = this.compute.taskRoles.employerApi;
    if (employerApiSg !== undefined && employerApiRole !== undefined) {
      cache.allowFrom(employerApiSg, 'Valkey from the employer API (emp: keys only)');
      cache.grantConnect(employerApiRole, 'employer');
    }

    const resumeSandbox = (this.resumeSandbox = new ResumeSandbox(this, 'ResumeSandbox', {
      config,
      vpc,
      logKey: this.keys.telemetry,
    }));
    resumeSandbox.grantInvoke(this.compute.taskRoles.workers);

    // The Auto lane runner (T-409 part 3). Deployed only once its private attempt API URL is set.
    let runnerNetwork: RunnerNetwork | undefined;
    if (config.autoRunnerApiUrl !== undefined) {
      if (config.autoRunnerApiCertificateArn === undefined) {
        throw new Error(
          `Set ${config.name}AutoRunnerApiCertificateArn: the internal attempt API terminates TLS for ${config.autoRunnerApiUrl}.`,
        );
      }
      const hostName = new URL(config.autoRunnerApiUrl).hostname;
      // 3b-2: the runner lives in its own VPC (firewalled egress) and reaches the attempt API only
      // through PrivateLink. `egressIsolated` flips in 3b-2c, after the dev soak.
      const runnerCidr = RUNNER_NETWORK_CIDR[config.name];
      // A nested stack: the lane's runner VPC, firewalls, attempt API and runner are ~120 resources, and
      // the platform stack was within a handful of the 500 cap (T-409 follow-up, F-34). Only built
      // where the lane is deployed, so the other environments' templates do not change.
      const lane = (this.autoLaneStack = new NestedStack(this, 'AutoLane'));
      runnerNetwork = new RunnerNetwork(lane, 'RunnerNetwork', {
        config,
        logKey: this.keys.telemetry,
        cidr: runnerCidr,
        zones: config.autoRunnerZones,
        extraDnsNames: [hostName],
      });
      const attemptApi = new AttemptApiEndpoint(lane, 'AttemptApi', {
        vpc,
        runnerVpc: runnerNetwork.vpc,
        hostName,
        runnerCidr,
        certificateArn: config.autoRunnerApiCertificateArn,
        accessLogs: this.storage.albLogs,
        retainData,
      });
      this.attemptApi = attemptApi;
      attemptApi.allowTo(this.compute.securityGroups.api, 8080);
      runnerNetwork.runnerSg.addEgressRule(
        attemptApi.endpointSg,
        ec2.Port.tcp(443),
        'Attempt API endpoint (PrivateLink)',
      );
      const runner = new AutoRunner(lane, 'AutoRunner', {
        config,
        vpc: runnerNetwork.vpc,
        cluster: this.compute.cluster,
        secretsKey: this.keys.secrets,
        logKey: this.keys.telemetry,
        accessLogs: this.storage.accessLogs,
        attemptApiUrl: config.autoRunnerApiUrl,
        securityGroup: runnerNetwork.runnerSg,
        ...(props.images === undefined
          ? {}
          : { image: this.registry.imageRef('runner', props.images.runner) }),
        // True because the runner VPC with the firewalls above exists: this is the only place that
        // sets it, and prod synth fails without it.
        egressIsolated: true,
      });
      runner.allowLogDelivery(this.storage.accessLogs);
      runner.grantLauncher(this.compute.taskRoles.workers, this.compute.cluster, this.keys.secrets);
      this.autoRunner = { runner, network: runnerNetwork };
    }

    this.edge = new Edge(this, 'Edge', {
      config,
      vpc,
      accessLogs: this.storage.albLogs,
      logKey: this.keys.telemetry,
    });
    this.edge.allowTo(this.compute.securityGroups.api, 8080, 'ALB to API');
    this.edge.allowTo(this.compute.securityGroups.web, 3000, 'ALB to web');
    // T-965 part 5: the employer web is public; the employer API is reached only from it.
    const employerWebSg = this.compute.securityGroups.employerWeb;
    if (employerWebSg !== undefined) this.edge.allowTo(employerWebSg, 3100, 'ALB to employer web');
    this.wireServiceNetwork();

    new BudgetAlarms(this, 'Budget', { config, key: this.keys.telemetry });
    const observability = new Observability(this, 'Observability', {
      config,
      key: this.keys.telemetry,
      // The scanner logs clamd's plain text, not JSON lines, so no metric filter applies to it (and each
      // filter is one resource per group, against the 500-resource stack limit).
      // The gmail workers' group exists only where Gmail is configured (CO-18).
      logGroups: Object.entries(this.compute.logGroups)
        .filter(([name]) => name !== 'scanner')
        .map(([, group]) => group),
      workerLogGroups: [
        this.compute.logGroups.workers,
        this.compute.logGroups.privacyWorkers,
        ...(this.compute.logGroups.gmailWorkers === undefined
          ? []
          : [this.compute.logGroups.gmailWorkers]),
      ],
      crawlLogGroups: [this.compute.logGroups.crawlWorkers],
      loadBalancer: this.edge.loadBalancer,
    });
    this.alarmTopic = observability.topic;
    this.trailLogGroup = audit.trailLogGroup;
    this.keyUseAlarms(config.name, audit.trailLogGroup, observability.topic);
    cache.alarms(config.name, observability.topic);
    runnerNetwork?.dropAlarm.addAlarmAction(new SnsAction(observability.topic));
    const breakglass = new Breakglass(this, 'Breakglass', {
      config,
      logKey: this.keys.telemetry,
      trailLogGroup: audit.trailLogGroup,
      topic: observability.topic,
      dbInstanceResourceId: this.database.instance.instanceResourceId ?? '',
      reviewLogGroup: this.compute.logGroups.privacyWorkers,
    });
    // The network path for a break-glass session: a port forward through the bastion (CO-15).
    const bastion = new Bastion(this, 'Bastion', {
      config,
      vpc,
      databaseSecurityGroup: this.database.securityGroup,
    });
    this.database.allowFrom(bastion.securityGroup, 'Postgres from the break-glass bastion');
    // V12.3.3: TLS between the workers and clamd. No role but ECS's own may read the proxies' private keys.
    // A nested stack keeps the CA, role, key and alarm out of this stack's resource count (the 450 limit).
    this.serviceConnectTlsStack = new NestedStack(this, 'ServiceConnectTlsStack');
    this.serviceConnectTls = new ServiceConnectTls(
      this.serviceConnectTlsStack,
      'ServiceConnectTls',
      {
        envName: config.name,
        retainData,
        trailLogGroup: audit.trailLogGroup,
        topic: observability.topic,
      },
    );
    ServiceConnectTls.denySecretRead(
      this,
      'DenyServiceConnectTlsKeys',
      ...Object.values(this.compute.taskRoles),
      ...Object.values(this.compute.executionRoles),
      this.compute.migrate.executionRole,
      this.compute.migrate.taskRole,
      breakglass.role,
      breakglass.consoleRole,
      breakglass.reviewer.role as iam.IRole,
      breakglass.broker.role as iam.IRole,
      this.storage.auditVerifier,
      this.storage.restoreOperator,
      bastion.role,
    );
    this.breakglass = breakglass;
    const { services } = config;
    if (services.adminCertificateArn !== undefined) {
      // The console's own internal load balancer: reached through the bastion's port forward only.
      this.adminEndpoint = new AdminEndpoint(this, 'AdminEndpoint', {
        vpc,
        certificateArn: services.adminCertificateArn,
        accessLogs: this.storage.albLogs,
        retainData,
      });
      this.adminEndpoint.allowFrom(bastion.securityGroup, 'HTTPS from the bastion port forward');
      this.adminEndpoint.allowTo(this.compute.securityGroups.admin);
    }
    // CO-15: the console may invoke the broker only after the review job ran green here.
    if (services.breakglassReview === 'live')
      breakglass.grantConsoleInvoke(this.compute.taskRoles.admin);
    bastion.grantPortForward(breakglass.role);
    // The scheduled review (`privacy.breakglass_review`) runs in the privacy service (CO-13, CO-15).
    breakglass.grantReviewJob(
      this.compute.taskRoles.privacyWorkers,
      this.database.instance.instanceIdentifier,
    );

    new CfnOutput(this, 'ClusterName', { value: this.compute.cluster.clusterName });
    new CfnOutput(this, 'RegistryUriPrefix', {
      value: `${this.account}.dkr.ecr.${this.region}.${this.urlSuffix}/autopilot`,
    });
    new CfnOutput(this, 'MigrateSecurityGroupId', {
      value: this.compute.migrate.securityGroup.securityGroupId,
    });
    new CfnOutput(this, 'PrivateSubnetIds', {
      value: vpc
        .selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS })
        .subnetIds.join(','),
    });
    new CfnOutput(this, 'KvEndpoint', { value: cache.cache.attrEndpointAddress });
    new CfnOutput(this, 'KvCacheName', { value: cache.cacheName });
    new CfnOutput(this, 'KvUser', { value: cache.userId });
    new CfnOutput(this, 'KvWorkersUser', { value: cache.workersUserId });
    new CfnOutput(this, 'LoadBalancerDns', { value: this.edge.loadBalancer.loadBalancerDnsName });
    new CfnOutput(this, 'DatabaseEndpoint', {
      value: this.database.instance.dbInstanceEndpointAddress,
    });
    new CfnOutput(this, 'BastionInstanceId', { value: bastion.instance.instanceId });
  }

  /**
   * Who may call whom inside the cluster (T-702 5.5). All rules live here, in the stack that owns the
   * security groups, so the services stack only ever reads them (no cross-stack rule cycles).
   */
  private wireServiceNetwork(): void {
    const { api, workers, web, scanner } = this.compute.securityGroups;
    // web -> api over Service Connect (api.autopilot.internal:8080).
    web.addEgressRule(api, ec2.Port.tcp(8080), 'Web to API (Service Connect)');
    api.addIngressRule(web, ec2.Port.tcp(8080), 'API from web');
    // clamd INSTREAM has no authentication, so only the workers (which run files.scan, T-716) may
    // open 3310. The API no longer scans anything and has no route to the scanner.
    workers.addEgressRule(scanner, ec2.Port.tcp(3310), 'workers to clamd');
    scanner.addIngressRule(workers, ec2.Port.tcp(3310), 'clamd from workers');
    // T-965 part 5: employer web -> employer API (employer-api.autopilot.internal:8090), and nothing
    // else: no candidate service may call the employer API, and the employer web cannot reach the API.
    const { employerApi, employerWeb } = this.compute.securityGroups;
    if (employerApi !== undefined && employerWeb !== undefined) {
      employerWeb.addEgressRule(employerApi, ec2.Port.tcp(8090), 'Employer web to employer API');
      employerApi.addIngressRule(employerWeb, ec2.Port.tcp(8090), 'Employer API from employer web');
    }
  }

  /**
   * The migrate task (T-702 section 7): the api image's `migrate.js`, run by the deploy before any
   * service changes. Exits non-zero on any failure, which stops the deploy (AC 3).
   */
  private createMigrateTask(images: ImageDigests, envName: string): ecs.FargateTaskDefinition {
    const { migrate } = this.compute;
    const task = new ecs.FargateTaskDefinition(this, 'MigrateTask', {
      family: migrateFamily(envName),
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      executionRole: migrate.executionRole,
      taskRole: migrate.taskRole,
    });
    const linux = new ecs.LinuxParameters(this, 'MigrateLinux', { initProcessEnabled: true });
    linux.dropCapabilities(ecs.Capability.ALL);
    task.addContainer('migrate', {
      linuxParameters: linux,
      image: ecs.ContainerImage.fromRegistry(this.registry.imageRef('api', images.api)),
      command: ['/app/migrate.js'],
      readonlyRootFilesystem: true,
      user: '65532:65532',
      essential: true,
      environment: {
        // Recorded in the database: outside prod only a test organisation receives applications (T-969).
        AUTOPILOT_ENV: envName,
        DB_IAM_AUTH: '1',
        AWS_REGION: this.region,
        DATABASE_URL: `postgres://${MIGRATOR_LOGIN}@${this.database.instance.dbInstanceEndpointAddress}:5432/autopilot`,
      },
      logging: ecs.LogDrivers.awsLogs({ logGroup: migrate.logGroup, streamPrefix: 'migrate' }),
    });
    return task;
  }

  /** Use the configured AZs instead of a context lookup. */
  public override get availabilityZones(): string[] {
    return this.fixedAzs;
  }
  /**
   * Data-key Decrypt alarms (T-510 7a, ADR-0026; watchdog on #156): the privacy workers' unwrap
   * volume, any Decrypt by the general workers (an incident after the split), and denied probes.
   */
  private keyUseAlarms(envName: string, trailLogGroup: logs.ILogGroup, topic: sns.ITopic): void {
    const common = { envName, trailLogGroup, dataKey: this.keys.data, topic };
    new KeyUseAlarm(this, 'PrivacyWorkersDekUnwrap', {
      ...common,
      name: 'PrivacyWorkersDekUnwrap',
      role: this.compute.taskRoles.privacyWorkers,
      threshold: DECRYPT_ALARM_PER_HOUR,
      description:
        'Privacy workers unwrapped more user DEKs in an hour than the baseline (ADR-0026). ' +
        'Check running exports and deletions; if unexplained, follow the data key exposure playbook.',
    });
    new KeyUseAlarm(this, 'WorkersDekUnwrap', {
      ...common,
      name: 'WorkersDekUnwrap',
      role: this.compute.taskRoles.workers,
      threshold: 1,
      description:
        'The general workers role called Decrypt on the data key. It holds no grant (ADR-0026), ' +
        'so any call is an incident: follow the data key exposure playbook.',
    });
    // T-717 §13: the push-secret key may be opened by the workers role only. Any other principal
    // calling Decrypt on it (the API role, a human, a stray service) is an incident.
    new KeyUseAlarm(this, 'NotifyKeyOtherCaller', {
      ...common,
      dataKey: this.keys.notify,
      name: 'NotifyKeyOtherCaller',
      exceptRole: this.compute.taskRoles.workers,
      threshold: 1,
      description:
        'Something other than the workers role called Decrypt on the notify key (push secrets). ' +
        'Find the caller in CloudTrail and rotate the affected subscriptions.',
    });
    // ADR-0026 amendment (T-203): only the general workers (generate and open) and the API (open,
    // for the 24-hour review view) use the import staging key. Any other caller is an incident.
    new KeyUseAlarm(this, 'ImportKeyOtherCaller', {
      ...common,
      dataKey: this.keys.importKey,
      name: 'ImportKeyOtherCaller',
      exceptRoles: [this.compute.taskRoles.workers, this.compute.taskRoles.api],
      eventNames: ['Decrypt', 'GenerateDataKey'],
      threshold: 1,
      description:
        'Something other than the workers or API role used the resume import key (staged resume ' +
        'text). Find the caller in CloudTrail and follow the data key exposure playbook.',
    });
    // T-969: only the privacy workers (automatic sends) and the API (a person's own press of Send)
    // make the keys of copies that employers receive, and nothing opens
    // one yet: the employer API gets its own grant with the screens that show a copy.
    new KeyUseAlarm(this, 'SharedCopiesKeyOtherCaller', {
      ...common,
      dataKey: this.keys.sharedCopies,
      name: 'SharedCopiesKeyOtherCaller',
      exceptRoles: [this.compute.taskRoles.privacyWorkers, this.compute.taskRoles.api],
      eventNames: ['Decrypt', 'GenerateDataKey'],
      threshold: 1,
      description:
        'Something other than the privacy workers or API role used the shared copies key (applications that ' +
        'employers received). Find the caller in CloudTrail and follow the data key exposure playbook.',
    });
    // CO-20: the audit export key is used by the workers for GenerateDataKey and Encrypt (S3 PUT)
    // and, in a verification, by the MFA verifier role for Decrypt only. Two alarms, so a worker
    // Decrypt (or a verifier write) pages even though IAM blocks it today.
    new KeyUseAlarm(this, 'AuditExportKeyOtherWriter', {
      ...common,
      dataKey: this.keys.auditExport,
      name: 'AuditExportKeyOtherWriter',
      exceptRoles: [this.compute.taskRoles.workers],
      eventNames: ['GenerateDataKey', 'Encrypt'],
      threshold: 1,
      description:
        'Something other than the workers used the audit export key to write (the locked audit ' +
        'trail). Find the caller in CloudTrail and follow the incident playbook.',
    });
    new KeyUseAlarm(this, 'AuditExportKeyOtherReader', {
      ...common,
      dataKey: this.keys.auditExport,
      name: 'AuditExportKeyOtherReader',
      exceptRoles: [this.storage.auditVerifier],
      eventNames: ['Decrypt'],
      threshold: 1,
      description:
        'Something other than the audit verifier role decrypted with the audit export key, ' +
        'including the workers, which may only write. Find the caller in CloudTrail and follow ' +
        'the incident playbook.',
    });
    // TM-INB-01 (watchdog on #419, CO-18): Gmail refresh tokens may be opened only by the gmail
    // workers (sync, undo, disconnect) and the privacy workers (revoke on deletion). Any other
    // Decrypt of the credentials key, such as the general workers, the API role, a human or a stray
    // service, is an incident.
    new KeyUseAlarm(this, 'CredentialsKeyOtherCaller', {
      ...common,
      dataKey: this.keys.credentials,
      name: 'CredentialsKeyOtherCaller',
      exceptRoles: [
        ...(this.compute.taskRoles.gmailWorkers === undefined
          ? []
          : [this.compute.taskRoles.gmailWorkers]),
        this.compute.taskRoles.privacyWorkers,
      ],
      threshold: 1,
      description:
        'Something other than the gmail workers or privacy workers role called Decrypt on the ' +
        'credentials key (Gmail refresh tokens). Find the caller in CloudTrail, revoke the affected ' +
        'Gmail grants and follow the data key exposure playbook.',
    });
    new KeyUseAlarm(this, 'DataKeyDecryptDenied', {
      ...common,
      name: 'DataKeyDecryptDenied',
      deniedOnly: true,
      threshold: DENIED_DECRYPT_PER_HOUR,
      description:
        'Denied KMS Decrypt calls from any principal: possible probing of the data key. ' +
        'Find the caller in CloudTrail and follow the data key exposure playbook.',
    });
  }
}
