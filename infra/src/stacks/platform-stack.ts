import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { Audit } from '../constructs/audit.js';
import { BudgetAlarms } from '../constructs/budget.js';
import { Compute } from '../constructs/compute.js';
import { Database } from '../constructs/database.js';
import { Edge } from '../constructs/edge.js';
import { KeyUseAlarm } from '../constructs/key-use-alarm.js';
import { Keys } from '../constructs/keys.js';
import { Network } from '../constructs/network.js';
import { ResumeSandbox } from '../constructs/resume-sandbox.js';
import { Observability } from '../constructs/observability.js';
import { AppSecrets } from '../constructs/secrets.js';
import { Storage } from '../constructs/storage.js';

export interface PlatformStackProps extends StackProps {
  readonly config: EnvConfig;
}

/** Everything one environment needs: network, data, storage, compute, edge and cost alarms. */
export class PlatformStack extends Stack {
  public readonly keys: Keys;
  public readonly network: Network;
  public readonly storage: Storage;
  public readonly database: Database;
  public readonly compute: Compute;
  public readonly edge: Edge;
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
      retainData,
    });
    const audit = new Audit(this, 'Audit', {
      envName: config.name,
      retainData,
      logArchive: this.storage.logArchive,
      key: this.keys.telemetry,
      dataBuckets: [
        this.storage.documents,
        this.storage.traces,
        this.storage.practiceAudio,
        this.storage.deletionLedger,
        this.storage.compliance,
      ],
    });
    const secrets = new AppSecrets(this, 'Secrets', {
      envName: config.name,
      key: this.keys.secrets,
      retainData,
    });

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
    for (const sg of Object.values(this.compute.securityGroups)) {
      sg.addEgressRule(this.database.securityGroup, ec2.Port.tcp(5432), 'Postgres');
    }

    const resumeSandbox = new ResumeSandbox(this, 'ResumeSandbox', {
      config,
      vpc,
      logKey: this.keys.telemetry,
    });
    resumeSandbox.grantInvoke(this.compute.taskRoles.workers);

    this.edge = new Edge(this, 'Edge', {
      config,
      vpc,
      accessLogs: this.storage.albLogs,
      logKey: this.keys.telemetry,
    });
    this.edge.allowTo(this.compute.securityGroups.api, 8080, 'ALB to API');

    new BudgetAlarms(this, 'Budget', { config, key: this.keys.telemetry });
    const observability = new Observability(this, 'Observability', {
      config,
      key: this.keys.telemetry,
      logGroups: Object.values(this.compute.logGroups),
      loadBalancer: this.edge.loadBalancer,
    });
    new KeyUseAlarm(this, 'PrivacyWorkersDekUnwrap', {
      envName: config.name,
      trailLogGroup: audit.trailLogGroup,
      dataKey: this.keys.data,
      role: this.compute.taskRoles.privacyWorkers,
      topic: observability.topic,
    });

    new CfnOutput(this, 'ClusterName', { value: this.compute.cluster.clusterName });
    new CfnOutput(this, 'LoadBalancerDns', { value: this.edge.loadBalancer.loadBalancerDnsName });
    new CfnOutput(this, 'DatabaseEndpoint', {
      value: this.database.instance.dbInstanceEndpointAddress,
    });
  }

  /** Use the configured AZs instead of a context lookup. */
  public override get availabilityZones(): string[] {
    return this.fixedAzs;
  }
}
