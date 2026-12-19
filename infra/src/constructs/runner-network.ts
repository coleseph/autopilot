import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cr from 'aws-cdk-lib/custom-resources';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as nfw from 'aws-cdk-lib/aws-networkfirewall';
import * as r53r from 'aws-cdk-lib/aws-route53resolver';
import { Construct } from 'constructs';
import { AUTO_EGRESS_DOMAINS } from '@autopilot/contracts/auto-egress';
import type { EnvConfig } from '../config.js';

/** Drops per 5 minutes above which the alarm fires (a healthy runner makes none). */
export const FIREWALL_DROP_BASELINE_PER_5M = 5;

/** Stateful rules that must come first: nothing but TCP to 443 leaves the runner VPC. */
export const EGRESS_GUARD_RULES = [
  'drop udp $HOME_NET any -> any any (msg:"no udp"; sid:10; rev:1;)',
  'drop icmp $HOME_NET any -> any any (msg:"no icmp"; sid:11; rev:1;)',
  'drop tcp $HOME_NET any -> any !443 (msg:"tcp only to 443"; sid:12; rev:1;)',
  'drop ip $HOME_NET any -> any any (msg:"no non-tcp ip"; ip_proto:!TCP; sid:13; rev:1;)',
].join('\n');

export interface RunnerNetworkProps {
  readonly config: EnvConfig;
  readonly logKey: kms.IKey;
  /** CIDR of the runner-only VPC; must not overlap the main VPC (no route exists between them). */
  readonly cidr: string;
  /**
   * Extra DNS names the runners may resolve (the attempt API's PrivateLink endpoint name). They
   * are never added to the Network Firewall list: that traffic stays inside the VPC.
   */
  readonly extraDnsNames?: readonly string[];
}

/** `.example.com` style entries the Network Firewall domain list expects (subdomains included). */
export const firewallTargets = (domains: readonly string[]): string[] =>
  domains.map((d) => `.${d}`);

/** The DNS Firewall allow list: each domain and its subdomains, plus the AWS endpoint names. */
export function dnsAllowList(
  domains: readonly string[],
  region: string,
  extra: readonly string[] = [],
): string[] {
  const aws = [
    `api.ecr.${region}.amazonaws.com`,
    `*.dkr.ecr.${region}.amazonaws.com`,
    `logs.${region}.amazonaws.com`,
    `kms.${region}.amazonaws.com`,
    `s3.${region}.amazonaws.com`,
    `*.s3.${region}.amazonaws.com`,
  ];
  return [...domains.flatMap((d) => [d, `*.${d}`]), ...aws, ...extra];
}

/**
 * The Auto runner's own VPC (T-409 design 3b, option B, watchdog-approved):
 * - `runner` subnets have NO internet gateway route and no route to the main VPC; their only
 *   default route is the Network Firewall endpoint of the same AZ;
 * - `firewall` subnets hold the endpoints and route onward to the NAT in `public`;
 * - `public` holds only the NAT gateways and routes return traffic back through the firewall;
 * - Network Firewall: strict order, TLS SNI and HTTP Host allowlist of `AUTO_EGRESS_DOMAINS`,
 *   default action drop and alert, alert and flow logs to CloudWatch (KMS);
 * - DNS Firewall: allow the same domains plus the AWS endpoint names, block everything else with
 *   NODATA, fail closed, every query logged.
 * AWS APIs the execution role needs (ECR, logs, KMS, S3) are reached through endpoints inside
 * this VPC, so that traffic never touches the firewall path or the internet.
 */
export class RunnerNetwork extends Construct {
  public readonly vpc: ec2.Vpc;
  public readonly firewall: nfw.CfnFirewall;
  public readonly endpointSg: ec2.SecurityGroup;
  /** The runner task security group: 443 out only (firewall-forced) and to the endpoint SG. */
  public readonly runnerSg: ec2.SecurityGroup;
  public readonly allowedDomains: readonly string[];
  /** Fires when the firewall drops more than the baseline in 5 minutes; platform adds the action. */
  public dropAlarm!: cw.Alarm;

  constructor(scope: Construct, id: string, props: RunnerNetworkProps) {
    super(scope, id);
    const { config } = props;
    const region = Stack.of(this).region;
    const removalPolicy = config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    this.allowedDomains = AUTO_EGRESS_DOMAINS;

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr(props.cidr),
      availabilityZones: config.availabilityZones,
      natGateways: config.natGateways,
      restrictDefaultSecurityGroup: true,
      createInternetGateway: true,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 28 },
        { name: 'firewall', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 28 },
        { name: 'runner', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 26 },
      ],
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
    });

    this.endpointSg = new ec2.SecurityGroup(this, 'EndpointSg', {
      vpc: this.vpc,
      description: 'Interface endpoints in the runner VPC: HTTPS from the runner subnets',
      allowAllOutbound: false,
    });
    this.endpointSg.addIngressRule(ec2.Peer.ipv4(props.cidr), ec2.Port.tcp(443), 'HTTPS in VPC');
    this.runnerSg = new ec2.SecurityGroup(this, 'RunnerSg', {
      vpc: this.vpc,
      description: 'Auto runner tasks: no ingress; HTTPS out only (through the firewall)',
      allowAllOutbound: false,
    });
    this.runnerSg.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS via the firewall');
    this.runnerSg.addEgressRule(this.endpointSg, ec2.Port.tcp(443), 'AWS endpoints in the VPC');
    const endpoints: Record<string, ec2.InterfaceVpcEndpointAwsService> = {
      Logs: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      EcrApi: ec2.InterfaceVpcEndpointAwsService.ECR,
      EcrDocker: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      Kms: ec2.InterfaceVpcEndpointAwsService.KMS,
    };
    for (const [name, service] of Object.entries(endpoints)) {
      this.vpc.addInterfaceEndpoint(name, {
        service,
        securityGroups: [this.endpointSg],
        subnets: { subnetGroupName: 'runner' },
        privateDnsEnabled: true,
        open: false,
      });
    }

    this.firewall = this.buildNetworkFirewall(props, removalPolicy);
    this.routeThroughFirewall();
    this.buildDnsFirewall(props, region, removalPolicy);

    const flow = new logs.LogGroup(this, 'FlowLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy,
    });
    this.vpc.addFlowLog('FlowLog', {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(flow),
      trafficType: ec2.FlowLogTrafficType.ALL,
    });
  }

  private buildNetworkFirewall(props: RunnerNetworkProps, removalPolicy: RemovalPolicy) {
    const domains = new nfw.CfnRuleGroup(this, 'DomainAllow', {
      ruleGroupName: `${props.config.name}-auto-runner-domains`,
      type: 'STATEFUL',
      capacity: 100,
      ruleGroup: {
        rulesSource: {
          rulesSourceList: {
            generatedRulesType: 'ALLOWLIST',
            targetTypes: ['TLS_SNI'],
            targets: firewallTargets(AUTO_EGRESS_DOMAINS),
          },
        },
        statefulRuleOptions: { ruleOrder: 'STRICT_ORDER' },
      },
    });
    // Priority 0: strict order drops only ESTABLISHED flows by default, so the first packet of a
    // UDP flow, ICMP or any non-TCP protocol (QUIC, a datagram to a public resolver) would pass.
    // Drop everything that is not TCP to 443 before anything else can allow it.
    const egressGuard = new nfw.CfnRuleGroup(this, 'EgressGuard', {
      ruleGroupName: `${props.config.name}-auto-runner-guard`,
      type: 'STATEFUL',
      capacity: 20,
      ruleGroup: {
        rulesSource: { rulesString: EGRESS_GUARD_RULES },
        statefulRuleOptions: { ruleOrder: 'STRICT_ORDER' },
      },
    });
    // The handshake needs a rule too, because only established flows are dropped by default.
    const handshake = new nfw.CfnRuleGroup(this, 'Handshake', {
      ruleGroupName: `${props.config.name}-auto-runner-handshake`,
      type: 'STATEFUL',
      capacity: 10,
      ruleGroup: {
        rulesSource: {
          rulesString:
            'pass tcp $HOME_NET any -> $EXTERNAL_NET 443 (msg:"tcp handshake to 443"; flow:not_established; sid:1; rev:1;)',
        },
        statefulRuleOptions: { ruleOrder: 'STRICT_ORDER' },
      },
    });
    const policy = new nfw.CfnFirewallPolicy(this, 'Policy', {
      firewallPolicyName: `${props.config.name}-auto-runner`,
      firewallPolicy: {
        statelessDefaultActions: ['aws:forward_to_sfe'],
        statelessFragmentDefaultActions: ['aws:forward_to_sfe'],
        statefulDefaultActions: ['aws:drop_established', 'aws:alert_established'],
        statefulEngineOptions: { ruleOrder: 'STRICT_ORDER' },
        statefulRuleGroupReferences: [
          { resourceArn: egressGuard.attrRuleGroupArn, priority: 0 },
          { resourceArn: handshake.attrRuleGroupArn, priority: 1 },
          { resourceArn: domains.attrRuleGroupArn, priority: 2 },
        ],
      },
    });
    const firewall = new nfw.CfnFirewall(this, 'Firewall', {
      firewallName: `${props.config.name}-auto-runner`,
      firewallPolicyArn: policy.attrFirewallPolicyArn,
      vpcId: this.vpc.vpcId,
      subnetMappings: this.vpc
        .selectSubnets({ subnetGroupName: 'firewall' })
        .subnetIds.map((subnetId) => ({ subnetId })),
      deleteProtection: props.config.retainData,
      subnetChangeProtection: props.config.retainData,
    });
    firewall.applyRemovalPolicy(removalPolicy);

    const alerts = new logs.LogGroup(this, 'FirewallAlerts', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy,
    });
    const flows = new logs.LogGroup(this, 'FirewallFlows', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy,
    });
    new nfw.CfnLoggingConfiguration(this, 'FirewallLogging', {
      firewallArn: firewall.ref,
      loggingConfiguration: {
        logDestinationConfigs: [
          {
            logType: 'ALERT',
            logDestinationType: 'CloudWatchLogs',
            logDestination: { logGroup: alerts.logGroupName },
          },
          {
            logType: 'FLOW',
            logDestinationType: 'CloudWatchLogs',
            logDestination: { logGroup: flows.logGroupName },
          },
        ],
      },
    });
    const filter = new logs.MetricFilter(this, 'FirewallDrops', {
      logGroup: alerts,
      metricNamespace: 'Autopilot/RunnerNetwork',
      metricName: 'FirewallDrops',
      filterPattern: logs.FilterPattern.stringValue('$.event.alert.action', '=', 'blocked'),
      metricValue: '1',
    });
    this.dropAlarm = new cw.Alarm(this, 'FirewallDropsAlarm', {
      metric: filter.metric({ statistic: 'Sum', period: Duration.minutes(5) }),
      threshold: FIREWALL_DROP_BASELINE_PER_5M,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      alarmDescription:
        'Auto runner Network Firewall dropped more connections than the baseline in 5 minutes: a runner tried to reach a host outside the allowlist. Check the alert log and the attempt traces; never widen the allowlist to silence it.',
    });
    return firewall;
  }

  /**
   * Per AZ: runner -> firewall endpoint of THAT AZ; NAT-side return traffic -> the same endpoint.
   * The firewall subnets already default-route to the NAT. `attrEndpointIds` carries no documented
   * AZ order, so the endpoint of each AZ is read from `DescribeFirewall` `SyncStates[az]`.
   */
  private routeThroughFirewall(): void {
    const runnerSubnets = this.vpc.selectSubnets({ subnetGroupName: 'runner' }).subnets;
    const publicSubnets = this.vpc.selectSubnets({ subnetGroupName: 'public' }).subnets;
    runnerSubnets.forEach((runner, i) => {
      const pub = publicSubnets[i] as ec2.ISubnet;
      const az = runner.availabilityZone;
      const lookup = new cr.AwsCustomResource(this, `EndpointOf${i}`, {
        onUpdate: {
          service: 'NetworkFirewall',
          action: 'describeFirewall',
          parameters: { FirewallArn: this.firewall.ref },
          physicalResourceId: cr.PhysicalResourceId.of(`${this.firewall.ref}/${az}`),
        },
        policy: cr.AwsCustomResourcePolicy.fromStatements([
          new iam.PolicyStatement({
            actions: ['network-firewall:DescribeFirewall'],
            resources: [this.firewall.ref],
          }),
        ]),
        installLatestAwsSdk: false,
      });
      const vpce = lookup.getResponseField(`FirewallStatus.SyncStates.${az}.Attachment.EndpointId`);
      new ec2.CfnRoute(this, `RunnerDefault${i}`, {
        routeTableId: runner.routeTable.routeTableId,
        destinationCidrBlock: '0.0.0.0/0',
        vpcEndpointId: vpce,
      });
      new ec2.CfnRoute(this, `NatReturn${i}`, {
        routeTableId: pub.routeTable.routeTableId,
        destinationCidrBlock: runner.ipv4CidrBlock,
        vpcEndpointId: vpce,
      });
    });
  }

  private buildDnsFirewall(
    props: RunnerNetworkProps,
    region: string,
    removalPolicy: RemovalPolicy,
  ) {
    const allow = new r53r.CfnFirewallDomainList(this, 'DnsAllowList', {
      name: `${props.config.name}-auto-runner-allow`,
      domains: dnsAllowList(AUTO_EGRESS_DOMAINS, region, props.extraDnsNames),
    });
    const blockAll = new r53r.CfnFirewallDomainList(this, 'DnsBlockAll', {
      name: `${props.config.name}-auto-runner-block-all`,
      domains: ['*'],
    });
    const group = new r53r.CfnFirewallRuleGroup(this, 'DnsRules', {
      name: `${props.config.name}-auto-runner`,
      firewallRules: [
        {
          priority: 100,
          action: 'ALLOW',
          firewallDomainListId: allow.attrId,
        },
        {
          priority: 200,
          action: 'BLOCK',
          blockResponse: 'NODATA',
          firewallDomainListId: blockAll.attrId,
        },
      ],
    });
    new r53r.CfnFirewallRuleGroupAssociation(this, 'DnsAssociation', {
      firewallRuleGroupId: group.attrId,
      vpcId: this.vpc.vpcId,
      priority: 101,
      name: `${props.config.name}-auto-runner`,
    });
    new r53r.CfnFirewallConfig(this, 'DnsFailClosed', {
      resourceId: this.vpc.vpcId,
      firewallFailOpen: 'DISABLED',
    });
    const queries = new logs.LogGroup(this, 'DnsQueryLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy,
    });
    const logging = new r53r.CfnResolverQueryLoggingConfig(this, 'DnsQueryLogging', {
      destinationArn: queries.logGroupArn,
    });
    new r53r.CfnResolverQueryLoggingConfigAssociation(this, 'DnsQueryLoggingAssociation', {
      resolverQueryLogConfigId: logging.attrId,
      resourceId: this.vpc.vpcId,
    });
  }
}
