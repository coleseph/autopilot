import { Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as appscaling from 'aws-cdk-lib/aws-applicationautoscaling';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { ApplicationScalingAction, SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { SERVICE_NAMESPACE, forService, type ServiceName } from '../constructs/compute.js';
import type { ImageDigests, ImageName } from '../constructs/registry.js';
import { CRAWL_SCALING, crawlMetric } from '../constructs/crawl-metrics.js';
import { enableServiceConnectTls } from '../constructs/service-connect-tls.js';
import { emfMetric } from '../constructs/slo-alarms.js';
import {
  ADMIN_PORT,
  API_PORT,
  CLAMD_PORT,
  CRAWL_WORKERS_MAX_TASKS,
  EMPLOYER_API_INTERNAL_HOST,
  EMPLOYER_API_PORT,
  EMPLOYER_WEB_PORT,
  secretEnvFor,
  WEB_PORT,
  WORKERS_HEALTH_PORT,
  deployEnv,
  plainEnvironment,
  serviceHosts,
  type AppService,
  type AutoRunnerInputs,
  type EnvInputs,
} from '../constructs/service-env.js';
import type { MailStack } from './mail-stack.js';
import type { PlatformStack } from './platform-stack.js';

export interface ServicesStackProps extends StackProps {
  readonly config: EnvConfig;
  readonly platform: PlatformStack;
  /** Digests of the images to run: required, never a default (T-702 section 5). */
  readonly images: ImageDigests;
  /** Present when the environment sends notifications (T-717 part 5c). */
  readonly mail?: MailStack;
}

/** The scanner is infrastructure other services depend on: it never runs fewer than one task. */
export const SCANNER_MIN_TASKS = 1;

/** clamd size limits in MiB: at least the largest upload cap (50 MiB audio) with headroom (T-716). */
export const CLAMD_MAX_MIB = 60;

interface Sizing {
  readonly cpu: number;
  readonly memoryMiB: number;
}

const SIZE: Record<ServiceName, Sizing> = {
  api: { cpu: 512, memoryMiB: 1024 },
  web: { cpu: 512, memoryMiB: 1024 },
  workers: { cpu: 1024, memoryMiB: 2048 },
  privacyWorkers: { cpu: 256, memoryMiB: 512 },
  gmailWorkers: { cpu: 256, memoryMiB: 512 },
  // T-950: three lanes of I/O-bound fetches (26 slots) and HTML parsing; scale out, not up.
  crawlWorkers: { cpu: 512, memoryMiB: 1024 },
  admin: { cpu: 256, memoryMiB: 512 },
  scanner: { cpu: 512, memoryMiB: 2048 },
  employerApi: { cpu: 256, memoryMiB: 512 },
  employerWeb: { cpu: 256, memoryMiB: 512 },
  employerWorker: { cpu: 256, memoryMiB: 512 },
};

const ARM64: ecs.RuntimePlatform = {
  cpuArchitecture: ecs.CpuArchitecture.ARM64,
  operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
};

/**
 * The gmail service exists only where Gmail is configured (CO-18), and the employer services only
 * where the employer product is (T-965 part 5); every other service always runs.
 */
type Optional = 'gmailWorkers' | 'employerApi' | 'employerWeb' | 'employerWorker';
type Services<T> = Readonly<Record<Exclude<ServiceName, Optional>, T> & { [K in Optional]?: T }>;

/** The gmail workers' minimum running tasks: one, so mail sync never silently stops (CO-18). */
export const GMAIL_WORKERS_MIN_TASKS = 1;

/**
 * The running services (T-702 section 5): api, web, workers, privacy-workers, gmail-workers (when
 * Gmail is configured, CO-18) and admin from our images, plus the ClamAV `scanner`. Everything they need from the platform (roles, security groups,
 * log groups, listeners, secrets) is read from `PlatformStack`; this stack adds no security group rule
 * and no IAM statement, so the network and the permissions are reviewed in one place.
 */
export class ServicesStack extends Stack {
  public readonly services: Services<ecs.FargateService>;
  public readonly taskDefinitions: Services<ecs.TaskDefinition>;
  private readonly platform: PlatformStack;
  private readonly cfg: EnvConfig;
  private readonly images: ImageDigests;
  private readonly inputs: EnvInputs;
  private readonly groups = new Map<string, elbv2.ApplicationTargetGroup>();

  constructor(scope: Construct, id: string, props: ServicesStackProps) {
    super(scope, id, props);
    const { config, platform, images, mail } = props;
    const { domain } = config.services;
    if (domain === undefined) throw new Error(`${config.name}: services need ${config.name}Domain`);
    this.platform = platform;
    this.cfg = config;
    this.images = images;
    const hosts = serviceHosts(domain);
    const { broker, reviewer } = platform.breakglass;
    this.inputs = {
      config,
      hosts,
      region: this.region,
      dbEndpoint: platform.database.instance.dbInstanceEndpointAddress,
      dataKeyArn: platform.keys.data.keyArn,
      credentialsKeyArn: platform.keys.credentials.keyArn,
      objectsKeyArn: platform.keys.objects.keyArn,
      importKeyArn: platform.keys.importKey.keyArn,
      sharedCopiesKeyArn: platform.keys.sharedCopies.keyArn,
      resumeExtractFunction: platform.resumeSandbox.fn.functionName,
      ...(platform.autoRunner === undefined ? {} : { autoRunner: this.autoRunnerInputs(platform) }),
      documentsBucket: platform.storage.documents.bucketName,
      quarantineBucket: platform.storage.quarantine.bucketName,
      tracesBucket: platform.storage.traces.bucketName,
      deletionLedgerBucket: platform.storage.deletionLedger.bucketName,
      auditExportBucket: platform.storage.auditExport.bucketName,
      auditExportKeyArn: platform.keys.auditExport.keyArn,
      breakerFunction: broker.functionName,
      reviewerFunction: reviewer.functionName,
      dbAuditLogGroup: `/aws/rds/instance/${platform.database.instance.instanceIdentifier}/postgresql`,
      notifyKeyArn: platform.keys.notify.keyArn,
      tokenSigning: platform.keys.tokenSigning,
      kv: {
        endpoint: `${platform.cache.cache.attrEndpointAddress}:${platform.cache.cache.attrEndpointPort}`,
        cacheName: platform.cache.cacheName,
        apiUser: platform.cache.userId,
        workersUser: platform.cache.workersUserId,
        ...(platform.cache.employerUserId === undefined
          ? {}
          : { employerUser: platform.cache.employerUserId }),
      },
      ...(mail === undefined ? {} : { notify: mail.mail.workerEnvironment() }),
      ...(config.services.gmail === undefined ? {} : { gmail: config.services.gmail }),
      ...(config.services.vapidPublicKey === undefined
        ? {}
        : { vapidPublicKey: config.services.vapidPublicKey }),
      ...(config.services.fcm === undefined ? {} : { fcm: config.services.fcm }),
      version: images.api.slice('sha256:'.length, 'sha256:'.length + 12),
    };

    const api = this.appService('api', 'api', images.api);
    const web = this.appService('web', 'web', images.web);
    const workers = this.appService('workers', 'workers', images.workers);
    const privacyWorkers = this.appService('privacyWorkers', 'privacy-workers', images.workers);
    // CO-18: mailbox sync runs only where Gmail is configured; without it nothing can connect a
    // mailbox, so no gmail.* row is ever written and the service would have nothing to drain.
    const gmailWorkers =
      this.inputs.gmail === undefined
        ? undefined
        : this.appService('gmailWorkers', 'gmail-workers', images.workers);
    // T-950: the board crawl's lane loops. Always built: the general workers no longer schedule
    // `discovery.crawl`, so without this service no board would ever be refreshed.
    const crawlWorkers = this.appService('crawlWorkers', 'crawl-workers', images.workers);
    const admin = this.appService('admin', 'admin', images.admin);
    // T-965 part 5: the employer API runs the api image's employer.js; the employer web its own image.
    const employer =
      config.services.employer === undefined
        ? undefined
        : {
            employerApi: this.appService('employerApi', 'employer-api', images.api),
            employerWeb: this.appService('employerWeb', 'employer-web', images.employer),
            // T-968: the workers image's employer.js; it checks company domains.
            employerWorker: this.appService('employerWorker', 'employer-worker', images.workers),
          };
    const scanner = this.scannerService();
    enableServiceConnectTls(scanner, platform.serviceConnectTls.block());
    this.taskDefinitions = {
      api: api.taskDefinition,
      web: web.taskDefinition,
      workers: workers.taskDefinition,
      privacyWorkers: privacyWorkers.taskDefinition,
      ...(gmailWorkers === undefined ? {} : { gmailWorkers: gmailWorkers.taskDefinition }),
      crawlWorkers: crawlWorkers.taskDefinition,
      admin: admin.taskDefinition,
      scanner: scanner.taskDefinition,
      ...(employer === undefined
        ? {}
        : {
            employerApi: employer.employerApi.taskDefinition,
            employerWeb: employer.employerWeb.taskDefinition,
            employerWorker: employer.employerWorker.taskDefinition,
          }),
    };
    this.services = {
      api,
      web,
      workers,
      privacyWorkers,
      ...(gmailWorkers === undefined ? {} : { gmailWorkers }),
      crawlWorkers,
      admin,
      scanner,
      ...(employer ?? {}),
    };
    this.route(api, web, admin);
    this.scale(api, web);
    if (employer !== undefined) {
      this.routeEmployer(employer.employerWeb);
      this.employerWorkerAlarm(employer.employerWorker);
    }
    this.scaleWorkers(workers);
    this.scaleCrawl(crawlWorkers);
    this.crawlAlarms(crawlWorkers);
    this.scannerAlarm(scanner);
    if (gmailWorkers !== undefined) this.gmailWorkersAlarm(gmailWorkers);
  }

  /** T-759: the runner launcher's settings for the general workers. Opens no send route. */
  private autoRunnerInputs(platform: PlatformStack): AutoRunnerInputs {
    const lane = platform.autoRunner;
    if (lane === undefined) throw new Error('the Auto lane is not deployed');
    const subnets = Object.fromEntries(
      Object.entries(lane.network.vendorSubnets).map(([vendor, list]) => [
        vendor,
        list.map((subnet) => subnet.subnetId),
      ]),
    );
    return {
      cluster: platform.compute.cluster.clusterName,
      taskFamily: lane.runner.family,
      subnetsJson: this.toJsonString(subnets),
      securityGroup: lane.runner.securityGroup.securityGroupId,
      handoffBucket: lane.runner.handoff.bucketName,
      kmsKeyArn: platform.keys.secrets.keyArn,
    };
  }

  private get prod(): boolean {
    return this.cfg.name === 'prod';
  }

  private role(name: string, arn: string): iam.IRole {
    // Immutable: the platform stack owns every statement on these roles; nothing is added here.
    return iam.Role.fromRoleArn(this, name, arn, { mutable: false });
  }

  private taskDefinition(service: ServiceName, family: string, arch: ecs.RuntimePlatform) {
    const { compute } = this.platform;
    return new ecs.FargateTaskDefinition(this, `${family}Task`, {
      family: `autopilot-${this.cfg.name}-${family}`,
      cpu: SIZE[service].cpu,
      memoryLimitMiB: SIZE[service].memoryMiB,
      runtimePlatform: arch,
      executionRole: this.role(
        `${family}Exec`,
        forService(compute.executionRoles, service).roleArn,
      ),
      taskRole: this.role(`${family}Role`, forService(compute.taskRoles, service).roleArn),
    });
  }

  /** The common shape of a service from our own images (T-702 5.1 and section 3.3). */
  private appService(service: AppService, family: string, digest: string): ecs.FargateService {
    const { compute, registry } = this.platform;
    const taskDef = this.taskDefinition(service, family, ARM64);
    const secrets: Record<string, ecs.Secret> = {};
    for (const f of secretEnvFor(service, {
      notify: this.inputs.notify !== undefined,
      gmail: this.inputs.gmail !== undefined,
    })) {
      secrets[f.name] = ecs.Secret.fromSecretsManager(
        this.platform.appSecrets.secrets[f.secret],
        f.name,
      );
    }
    const image = registry.imageRef(IMAGE_OF[service], digest);
    const linux = new ecs.LinuxParameters(this, `${family}Linux`, { initProcessEnabled: true });
    linux.dropCapabilities(ecs.Capability.ALL);
    const ports: Partial<Record<AppService, number>> = {
      api: API_PORT,
      web: WEB_PORT,
      admin: ADMIN_PORT,
      employerApi: EMPLOYER_API_PORT,
      employerWeb: EMPLOYER_WEB_PORT,
    };
    const port: number | undefined = ports[service];
    taskDef.addVolume({ name: 'tmp' });
    const container = taskDef.addContainer(family, {
      image: ecs.ContainerImage.fromRegistry(image),
      essential: true,
      user: '65532:65532',
      readonlyRootFilesystem: true,
      linuxParameters: linux,
      stopTimeout: Duration.seconds(30),
      ...(service === 'employerApi' || service === 'employerWorker'
        ? { command: ['/app/employer.js'] }
        : {}),
      environment: plainEnvironment(service, this.inputs),
      secrets,
      logging: ecs.LogDrivers.awsLogs({
        logGroup: forService(compute.logGroups, service),
        streamPrefix: family,
      }),
      healthCheck: {
        command: ['CMD', '/nodejs/bin/node', ...healthProbe(service)],
        interval: Duration.seconds(15),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(30),
      },
      ...(port === undefined
        ? {}
        : {
            portMappings: [
              { containerPort: port, name: family, appProtocol: ecs.AppProtocol.http },
            ],
          }),
    });
    container.addMountPoints({ sourceVolume: 'tmp', containerPath: '/tmp', readOnly: false });
    return this.fargateService(service, family, taskDef, port);
  }

  private fargateService(
    service: ServiceName,
    family: string,
    taskDefinition: ecs.FargateTaskDefinition,
    port: number | undefined,
    serviceConnect?: ecs.ServiceConnectProps,
  ): ecs.FargateService {
    const { compute } = this.platform;
    const desired = this.desiredCount(service);
    return new ecs.FargateService(this, `${family}Service`, {
      serviceName: `autopilot-${this.cfg.name}-${family}`,
      cluster: compute.cluster,
      taskDefinition,
      desiredCount: desired,
      platformVersion: ecs.FargatePlatformVersion.VERSION1_4,
      circuitBreaker: { enable: true, rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      securityGroups: [forService(compute.securityGroups, service)],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      propagateTags: ecs.PropagatedTagSource.SERVICE,
      enableExecuteCommand: false,
      serviceConnectConfiguration: serviceConnect ?? this.connectConfig(service, family, port),
      ...(port !== undefined && service !== 'scanner'
        ? { healthCheckGracePeriod: Duration.seconds(60) }
        : {}),
    });
  }

  /**
   * Service Connect: the API is reachable as `api.autopilot.internal` (web calls it) and the scanner
   * as `scanner.autopilot.internal` (the API and workers call it). A client-only member names the
   * namespace and exposes nothing.
   */
  private connectConfig(
    service: ServiceName,
    family: string,
    port: number | undefined,
  ): ecs.ServiceConnectProps | undefined {
    if (service === 'api' && port !== undefined) {
      return {
        namespace: SERVICE_NAMESPACE,
        services: [{ portMappingName: family, dnsName: `api.${SERVICE_NAMESPACE}`, port }],
      };
    }
    // T-965 part 5: the employer API is reachable inside the cluster only, from the employer web
    // (platform-stack's rules); it has no public listener rule.
    if (service === 'employerApi' && port !== undefined) {
      return {
        namespace: SERVICE_NAMESPACE,
        services: [{ portMappingName: family, dnsName: EMPLOYER_API_INTERNAL_HOST, port }],
      };
    }
    // web, the employer web and workers call other services; admin, privacy and gmail workers none.
    if (service === 'web' || service === 'workers' || service === 'employerWeb')
      return { namespace: SERVICE_NAMESPACE };
    return undefined;
  }

  private desiredCount(service: ServiceName): number {
    // Two tasks in every environment that has more than one AZ's worth of users to protect.
    if (service === 'api' || service === 'web') return this.cfg.name === 'dev' ? 1 : 2;
    if (service === 'employerApi' || service === 'employerWeb') return this.prod ? 2 : 1;
    return 1;
  }

  /** The ClamAV scanner (decision 10): its own small service, a pinned image mirrored into ECR. */
  private scannerService(): ecs.FargateService {
    const { compute, registry } = this.platform;
    // The upstream image is amd64 only (checked 2026-12-23: no arm64 manifest), so this one service
    // runs on x86_64 Fargate. It starts as root under s6 and writes signatures and sockets, so it
    // keeps a writable root. No credential, no AWS permission, one inbound port, from the workers only.
    const taskDef = this.taskDefinition('scanner', 'scanner', {
      cpuArchitecture: ecs.CpuArchitecture.X86_64,
      operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
    });
    const scannerLinux = new ecs.LinuxParameters(this, 'scannerLinux', {
      initProcessEnabled: true,
    });
    // Fargate cannot add capabilities (only SYS_PTRACE is accepted), so keep its defaults and drop what
    // s6, clamd and freshclam do not use. KILL and FOWNER stay: s6 signals its services and freshclam
    // owns the signature files.
    scannerLinux.dropCapabilities(
      ecs.Capability.NET_RAW,
      ecs.Capability.MKNOD,
      ecs.Capability.SYS_CHROOT,
      ecs.Capability.AUDIT_WRITE,
      ecs.Capability.SETFCAP,
      ecs.Capability.SETPCAP,
      ecs.Capability.NET_BIND_SERVICE,
    );
    taskDef.addContainer('scanner', {
      linuxParameters: scannerLinux,
      image: ecs.ContainerImage.fromRegistry(registry.imageRef('clamav', this.images.clamav)),
      essential: true,
      // T-716: clamd's 25 MB default would fail every 50 MiB audio upload, and a failed scan is never
      // clean. The upload cap is 50 MiB (packages/files UPLOAD_POLICY); a test pins these to it.
      environment: {
        CLAMD_CONF_StreamMaxLength: `${CLAMD_MAX_MIB}M`,
        CLAMD_CONF_MaxFileSize: `${CLAMD_MAX_MIB}M`,
        CLAMD_CONF_MaxScanSize: `${CLAMD_MAX_MIB}M`,
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup: compute.logGroups.scanner,
        streamPrefix: 'scanner',
      }),
      // No appProtocol: Service Connect proxies plain TCP. clamd speaks its own INSTREAM protocol, and an
      // http/http2 codec in the proxy would reject every scan.
      portMappings: [{ containerPort: CLAMD_PORT, name: 'scanner' }],
      // The image's own check; signatures load for several minutes after a cold start.
      healthCheck: {
        command: ['CMD-SHELL', 'clamdcheck.sh'],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(10),
        retries: 3,
        startPeriod: Duration.seconds(300),
      },
    });
    return this.fargateService('scanner', 'scanner', taskDef, CLAMD_PORT, {
      namespace: SERVICE_NAMESPACE,
      services: [
        { portMappingName: 'scanner', dnsName: `scanner.${SERVICE_NAMESPACE}`, port: CLAMD_PORT },
      ],
    });
  }

  /** One IP target group with the shared health check settings, remembered for scaling. */
  private targetGroupFor(
    id: string,
    port: number,
    svc: ecs.FargateService,
    path: string,
  ): elbv2.ApplicationTargetGroup {
    const group = new elbv2.ApplicationTargetGroup(this, id, {
      vpc: this.platform.network.vpc,
      port,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      deregistrationDelay: Duration.seconds(30),
      healthCheck: {
        path,
        healthyHttpCodes: '200',
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
        interval: Duration.seconds(15),
        timeout: Duration.seconds(5),
      },
    });
    svc.attachToApplicationTargetGroup(group);
    this.groups.set(id, group);
    return group;
  }

  /** Public host rules on the shared listener, and the admin rule on the internal one. */
  private route(api: ecs.FargateService, web: ecs.FargateService, admin: ecs.FargateService): void {
    const { edge, adminEndpoint, attemptApi } = this.platform;
    const hosts = this.inputs.hosts;
    const tg = (
      id: string,
      port: number,
      svc: ecs.FargateService,
      path = '/readyz',
    ): elbv2.ApplicationTargetGroup => this.targetGroupFor(id, port, svc, path);
    const apiGroup = tg('ApiTargets', API_PORT, api);
    const webGroup = tg('WebTargets', WEB_PORT, web, '/healthz');
    const adminGroup = tg('AdminTargets', ADMIN_PORT, admin);
    if (edge.listener === undefined || adminEndpoint === undefined)
      throw new Error('services need the public certificate and the admin certificate');
    new elbv2.ApplicationListenerRule(this, 'ApiHost', {
      listener: edge.listener,
      priority: 10,
      conditions: [elbv2.ListenerCondition.hostHeaders([hosts.api])],
      action: elbv2.ListenerAction.forward([apiGroup]),
    });
    new elbv2.ApplicationListenerRule(this, 'WebHost', {
      listener: edge.listener,
      priority: 20,
      conditions: [elbv2.ListenerCondition.hostHeaders([hosts.app])],
      action: elbv2.ListenerAction.forward([webGroup]),
    });
    // The apex sends people to the app; it never serves anything itself.
    new elbv2.ApplicationListenerRule(this, 'ApexRedirect', {
      listener: edge.listener,
      priority: 30,
      conditions: [elbv2.ListenerCondition.hostHeaders([hosts.app.replace(/^app\./u, '')])],
      action: elbv2.ListenerAction.redirect({
        host: hosts.app,
        protocol: 'HTTPS',
        port: '443',
        permanent: true,
      }),
    });
    new elbv2.ApplicationListenerRule(this, 'AdminAll', {
      listener: adminEndpoint.listener,
      priority: 10,
      conditions: [elbv2.ListenerCondition.pathPatterns(['/*'])],
      action: elbv2.ListenerAction.forward([adminGroup]),
    });
    // The runner's private attempt API terminates on the same API tasks (T-409 3b).
    if (attemptApi !== undefined) api.attachToApplicationTargetGroup(attemptApi.targetGroup);
  }

  /**
   * T-965 part 5: `employers.<domain>` on the shared listener goes to the employer web only. The
   * employer API has no public route at all; the WAF's employer sign-in rule is on the shared ACL.
   */
  private routeEmployer(employerWeb: ecs.FargateService): void {
    const { edge } = this.platform;
    if (edge.listener === undefined) throw new Error('services need the public certificate');
    // Liveness only, as for web: the employer web must not restart while the employer API is down.
    const group = this.targetGroupFor(
      'EmployerWebTargets',
      EMPLOYER_WEB_PORT,
      employerWeb,
      '/healthz',
    );
    new elbv2.ApplicationListenerRule(this, 'EmployerHost', {
      listener: edge.listener,
      priority: 25,
      conditions: [elbv2.ListenerCondition.hostHeaders([this.inputs.hosts.employer])],
      action: elbv2.ListenerAction.forward([group]),
    });
  }

  /**
   * api and web scale on requests per task and CPU in prod (min 2, so two AZs); dev stays at one.
   * The general workers scale separately (scaleWorkers); the privacy workers, admin and scanner stay at one.
   */
  private scale(api: ecs.FargateService, web: ecs.FargateService): void {
    if (!this.prod) return;
    const wire = (svc: ecs.FargateService, max: number, requests: number, group: string): void => {
      const target = svc.autoScaleTaskCount({ minCapacity: 2, maxCapacity: max });
      target.scaleOnCpuUtilization(`${group}Cpu`, {
        targetUtilizationPercent: 60,
        scaleInCooldown: Duration.seconds(300),
      });
      target.scaleOnRequestCount(`${group}Requests`, {
        requestsPerTarget: requests,
        targetGroup: this.targetGroup(`${group}Targets`),
        scaleInCooldown: Duration.seconds(300),
      });
    };
    wire(api, 8, 200, 'Api');
    wire(web, 6, 100, 'Web');
  }

  /**
   * General workers (T-702, executor slots): one to four tasks, stepped on the oldest due outbox row,
   * which is the backlog the dispatcher cannot keep up with. +1 task when it has been over 120 s for 3
   * minutes; -1 when it has been under 30 s for 15 minutes. Each task takes an executor slot
   * (WORKER_MAX_SLOTS is twice the maximum, so a rolling deploy can start tasks before old ones stop).
   * Missing data never scales in: it counts as not below 30 s, so a stopped snapshot job takes the scale-in alarm to OK rather than leaving it in ALARM (which would keep stepping the fleet down).
   */
  private scaleWorkers(workers: ecs.FargateService): void {
    if (!this.prod) return;
    const target = workers.autoScaleTaskCount({ minCapacity: 1, maxCapacity: 4 });
    const step = (id: string, change: number, cooldown: Duration): ApplicationScalingAction => {
      const action = new appscaling.StepScalingAction(this, `Workers${id}Action`, {
        scalingTarget: target,
        adjustmentType: appscaling.AdjustmentType.CHANGE_IN_CAPACITY,
        metricAggregationType: appscaling.MetricAggregationType.MAXIMUM,
        cooldown,
      });
      action.addAdjustment(
        change > 0 ? { lowerBound: 0, adjustment: change } : { upperBound: 0, adjustment: change },
      );
      return new ApplicationScalingAction(action);
    };
    const age = emfMetric('outbox.oldest_pending_seconds', { statistic: 'Maximum' });
    const out = new cw.Alarm(this, 'WorkersBacklogHigh', {
      alarmDescription:
        'Oldest due outbox row over 120 s for 3 minutes: add a general worker task.',
      metric: age,
      threshold: 120,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    out.addAlarmAction(step('Out', 1, Duration.seconds(120)));
    const inn = new cw.Alarm(this, 'WorkersBacklogLow', {
      alarmDescription:
        'Oldest due outbox row under 30 s for 15 minutes: remove a general worker task.',
      metric: age,
      threshold: 30,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 15,
      datapointsToAlarm: 15,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    inn.addAlarmAction(step('In', -1, Duration.seconds(300)));
  }

  /**
   * Crawl workers (T-950 D7): one to ten tasks, stepped on the oldest due board of any lane (the
   * `crawl.lane.oldest_due_age_s` line). +2 tasks when it has been over twice the minimum refresh
   * interval for 10 minutes; -1 when it has been under half of it for 30 minutes. The tasks share one
   * budget per host, so more tasks cannot raise any host's request rate: they only finish the
   * boards that are waiting. Missing data never scales in: no report counts as not below the bound.
   */
  private scaleCrawl(crawl: ecs.FargateService): void {
    if (!this.prod) return;
    const target = crawl.autoScaleTaskCount({
      minCapacity: CRAWL_SCALING.minTasks,
      maxCapacity: CRAWL_WORKERS_MAX_TASKS,
    });
    const step = (id: string, change: number, cooldown: Duration): ApplicationScalingAction => {
      const action = new appscaling.StepScalingAction(this, `Crawl${id}Action`, {
        scalingTarget: target,
        adjustmentType: appscaling.AdjustmentType.CHANGE_IN_CAPACITY,
        metricAggregationType: appscaling.MetricAggregationType.MAXIMUM,
        cooldown,
      });
      action.addAdjustment(
        change > 0 ? { lowerBound: 0, adjustment: change } : { upperBound: 0, adjustment: change },
      );
      return new ApplicationScalingAction(action);
    };
    const age = crawlMetric('CrawlLaneOldestDueAge', 'Maximum', Duration.minutes(1));
    const out = new cw.Alarm(this, 'CrawlBacklogHigh', {
      alarmDescription:
        'The oldest due board has waited over twice the minimum refresh interval for 10 minutes: add 2 crawl tasks.',
      metric: age,
      threshold: CRAWL_SCALING.outAboveSeconds,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: CRAWL_SCALING.outMinutes,
      datapointsToAlarm: CRAWL_SCALING.outMinutes,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    out.addAlarmAction(step('Out', 2, Duration.seconds(300)));
    const inn = new cw.Alarm(this, 'CrawlBacklogLow', {
      alarmDescription:
        'The oldest due board has waited under half the minimum refresh interval for 30 minutes: remove a crawl task.',
      metric: age,
      threshold: CRAWL_SCALING.inBelowSeconds,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: CRAWL_SCALING.inMinutes,
      datapointsToAlarm: CRAWL_SCALING.inMinutes,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    inn.addAlarmAction(step('In', -1, Duration.seconds(600)));
  }

  /**
   * No running crawl task means no board is refreshed: the general workers no longer schedule the
   * crawl, so nothing else will do it. Page after five minutes, as for the gmail workers.
   */
  private crawlAlarms(crawl: ecs.FargateService): void {
    const alarm = new cw.Alarm(this, 'CrawlWorkersDown', {
      alarmDescription:
        'Page: fewer than one crawl worker task is running, so no board is refreshed (T-950). Check the ' +
        'service events and the crawl-workers logs; docs/runbooks/crawl.md.',
      metric: new cw.Metric({
        namespace: 'ECS/ContainerInsights',
        metricName: 'RunningTaskCount',
        dimensionsMap: {
          ClusterName: this.platform.compute.cluster.clusterName,
          ServiceName: crawl.serviceName,
        },
        statistic: 'Minimum',
        period: Duration.minutes(1),
      }),
      threshold: CRAWL_SCALING.minTasks,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    alarm.addAlarmAction(new SnsAction(this.platform.alarmTopic));
  }

  private targetGroup(id: string): elbv2.ApplicationTargetGroup {
    const group = this.groups.get(id);
    if (group === undefined) throw new Error(`no target group ${id}`);
    return group;
  }

  /**
   * The gmail workers alone sync mail and refresh tokens (CO-18): fewer than one running task for
   * five minutes means no mailbox syncs and no disconnect is revoked, so page.
   */
  private gmailWorkersAlarm(service: ecs.FargateService): void {
    this.downAlarm(
      'GmailWorkersDown',
      service,
      GMAIL_WORKERS_MIN_TASKS,
      'Fewer than one gmail worker task is running: mail sync, undo and disconnect revokes wait ' +
        'until it is back (CO-18). Check the service events and the gmail-workers logs.',
    );
  }

  /** Only the employer worker checks company domains (T-968): stopped, no company gets verified. */
  private employerWorkerAlarm(service: ecs.FargateService): void {
    this.downAlarm(
      'EmployerWorkerDown',
      service,
      1,
      'No employer worker task is running: company checks and job listing wait until it is back ' +
        '(docs/runbooks/employer-verification.md). Check the service events and the employer-worker logs.',
    );
  }

  /** Page when a service has run fewer than `threshold` tasks for five minutes. */
  private downAlarm(
    id: string,
    service: ecs.FargateService,
    threshold: number,
    alarmDescription: string,
  ): void {
    const alarm = new cw.Alarm(this, id, {
      alarmDescription,
      metric: new cw.Metric({
        namespace: 'ECS/ContainerInsights',
        metricName: 'RunningTaskCount',
        dimensionsMap: {
          ClusterName: this.platform.compute.cluster.clusterName,
          ServiceName: service.serviceName,
        },
        statistic: 'Minimum',
        period: Duration.minutes(1),
      }),
      threshold,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    alarm.addAlarmAction(new SnsAction(this.platform.alarmTopic));
  }

  /** A scanner that is not running leaves every upload pending: page, do not wait for a user. */
  private scannerAlarm(scanner: ecs.FargateService): void {
    const alarm = new cw.Alarm(this, 'ScannerDown', {
      alarmDescription:
        'Fewer than one ClamAV task is running: uploads stay pending until it is back (fail closed).',
      metric: new cw.Metric({
        namespace: 'ECS/ContainerInsights',
        metricName: 'RunningTaskCount',
        dimensionsMap: {
          ClusterName: this.platform.compute.cluster.clusterName,
          ServiceName: scanner.serviceName,
        },
        statistic: 'Minimum',
        period: Duration.minutes(1),
      }),
      threshold: SCANNER_MIN_TASKS,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    alarm.addAlarmAction(new SnsAction(this.platform.alarmTopic));
  }
}

/** The container health check command: the image has no shell or curl, so a small script probes. */
function healthProbe(service: AppService): string[] {
  switch (service) {
    case 'api':
      return ['/app/healthcheck.mjs', `http://127.0.0.1:${String(API_PORT)}/readyz`];
    case 'web':
      // Liveness only: /readyz calls the API, and a web task must not restart when the API is down.
      return ['/app/healthcheck.mjs', `http://127.0.0.1:${String(WEB_PORT)}/healthz`];
    case 'workers':
    case 'privacyWorkers':
    case 'gmailWorkers':
    case 'crawlWorkers':
    case 'employerWorker':
      return ['/app/healthcheck.mjs', `http://127.0.0.1:${String(WORKERS_HEALTH_PORT)}/readyz`];
    case 'admin':
      return [
        '/app/apps/admin/dist/healthcheck.mjs',
        `http://127.0.0.1:${String(ADMIN_PORT)}/readyz`,
      ];
    case 'employerApi':
      // The api image's own probe script, against the employer process's port.
      return ['/app/healthcheck.mjs', `http://127.0.0.1:${String(EMPLOYER_API_PORT)}/readyz`];
    case 'employerWeb':
      return ['/app/healthcheck.mjs', `http://127.0.0.1:${String(EMPLOYER_WEB_PORT)}/healthz`];
  }
}

/** Which image each service runs: the worker fleets share one, and the employer API runs the api's
 * and the employer worker the workers'. */
const IMAGE_OF: Record<AppService, ImageName> = {
  api: 'api',
  workers: 'workers',
  privacyWorkers: 'workers',
  gmailWorkers: 'workers',
  crawlWorkers: 'workers',
  web: 'web',
  admin: 'admin',
  employerApi: 'api',
  employerWeb: 'employer',
  employerWorker: 'workers',
};

export { deployEnv };
