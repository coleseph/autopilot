import { RemovalPolicy } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

export interface NetworkProps {
  readonly config: EnvConfig;
  readonly logKey: kms.IKey;
}

/**
 * Three tiers: `public` holds only the load balancer and NAT; `app` (private,
 * NAT egress) holds ECS tasks and browser workers; `data` (isolated, no route
 * out) holds RDS. AWS APIs are reached through VPC endpoints.
 */
export class Network extends Construct {
  public readonly vpc: ec2.Vpc;

  constructor(scope: Construct, id: string, props: NetworkProps) {
    super(scope, id);
    const { config } = props;
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr(config.vpcCidr),
      availabilityZones: config.availabilityZones,
      natGateways: config.natGateways,
      restrictDefaultSecurityGroup: true,
      subnetConfiguration: [
        {
          name: 'public',
          subnetType: ec2.SubnetType.PUBLIC,
          cidrMask: 24,
          mapPublicIpOnLaunch: false,
        },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 20 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      gatewayEndpoints: {
        S3: { service: ec2.GatewayVpcEndpointAwsService.S3 },
      },
    });

    const flowLogGroup = new logs.LogGroup(this, 'FlowLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    this.vpc.addFlowLog('FlowLog', {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(flowLogGroup),
      trafficType: ec2.FlowLogTrafficType.ALL,
    });

    const endpointSg = new ec2.SecurityGroup(this, 'EndpointSg', {
      vpc: this.vpc,
      description: 'Interface VPC endpoints: HTTPS from inside the VPC only',
      allowAllOutbound: false,
    });
    endpointSg.addIngressRule(ec2.Peer.ipv4(config.vpcCidr), ec2.Port.tcp(443), 'HTTPS from VPC');

    addInterfaceEndpoints(this.vpc, config, endpointSg);
  }
}

/**
 * T-981: the nine interface endpoints. The six that services use go in `endpointZones.services`
 * zones and the three that only the break-glass machine uses (Session Manager) in
 * `endpointZones.breakGlass`; the first zones are taken, so the bastion's zone is always covered.
 */
function addInterfaceEndpoints(
  vpc: ec2.Vpc,
  config: EnvConfig,
  endpointSg: ec2.SecurityGroup,
): void {
  const serviceEndpoints: Record<string, ec2.InterfaceVpcEndpointAwsService> = {
    SecretsManager: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
    Kms: ec2.InterfaceVpcEndpointAwsService.KMS,
    Logs: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
    EcrApi: ec2.InterfaceVpcEndpointAwsService.ECR,
    EcrDocker: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
    Sts: ec2.InterfaceVpcEndpointAwsService.STS,
  };
  // Session Manager for the break-glass bastion (T-512 CO-15): the agent never needs the internet.
  const breakGlassEndpoints: Record<string, ec2.InterfaceVpcEndpointAwsService> = {
    Ssm: ec2.InterfaceVpcEndpointAwsService.SSM,
    SsmMessages: ec2.InterfaceVpcEndpointAwsService.SSM_MESSAGES,
    Ec2Messages: ec2.InterfaceVpcEndpointAwsService.EC2_MESSAGES,
  };
  // T-981: endpoints go in the first N zones. Private DNS makes every zone use them.
  const placed = [
    ...Object.entries(serviceEndpoints).map(
      ([n, s]) => [n, s, config.endpointZones.services] as const,
    ),
    ...Object.entries(breakGlassEndpoints).map(
      ([n, s]) => [n, s, config.endpointZones.breakGlass] as const,
    ),
  ];
  for (const [name, service, zones] of placed) {
    vpc.addInterfaceEndpoint(name, {
      service,
      securityGroups: [endpointSg],
      subnets: {
        subnetGroupName: 'app',
        availabilityZones: config.availabilityZones.slice(0, zones),
      },
      privateDnsEnabled: true,
      open: false,
    });
  }
}
