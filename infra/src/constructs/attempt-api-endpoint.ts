import { Duration } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as targets from 'aws-cdk-lib/aws-elasticloadbalancingv2-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as r53 from 'aws-cdk-lib/aws-route53';
import * as r53t from 'aws-cdk-lib/aws-route53-targets';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import { Construct } from 'constructs';
import { Stack } from 'aws-cdk-lib';

/** The only path the internal listener forwards: the Auto runner's attempt API. */
export const ATTEMPT_API_PATH = '/v1/internal/auto-attempt/*';

export interface AttemptApiEndpointProps {
  /** The main VPC (API tasks live here). */
  readonly vpc: ec2.IVpc;
  /** The runner-only VPC; it gets an interface endpoint and nothing else from the main VPC. */
  readonly runnerVpc: ec2.IVpc;
  /** Host the runner calls (from `<env>AutoRunnerApiUrl`); resolved privately in the runner VPC. */
  readonly hostName: string;
  /** The runner VPC CIDR as a literal (cdk-nag cannot validate tokens). */
  readonly runnerCidr: string;
  /** ACM certificate for `hostName`, terminated by the internal ALB. */
  readonly certificateArn: string;
  readonly accessLogs: s3.IBucket;
  readonly retainData: boolean;
}

/**
 * Private path for the Auto runner to the attempt API (T-409 design 3b, option B):
 * runner VPC interface endpoint -> PrivateLink endpoint service -> internal NLB -> internal ALB
 * (HTTPS, only `/v1/internal/auto-attempt/*` is forwarded, everything else 404) -> API tasks.
 * The ALB and NLB are not internet facing and only the account's own principals may connect.
 * T-702 registers the API service with `targetGroup`.
 */
export class AttemptApiEndpoint extends Construct {
  public readonly loadBalancer: elbv2.ApplicationLoadBalancer;
  public readonly targetGroup: elbv2.ApplicationTargetGroup;
  public readonly endpointSg: ec2.SecurityGroup;
  private readonly albSg: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: AttemptApiEndpointProps) {
    super(scope, id);
    const { account } = Stack.of(this);

    const albSg = new ec2.SecurityGroup(this, 'AlbSg', {
      vpc: props.vpc,
      description: 'Internal attempt API ALB: HTTPS from the PrivateLink NLB (in-VPC) only',
      allowAllOutbound: false,
    });
    // Only the PrivateLink NLB reaches the ALB: it has its own security group, and nothing else in
    // the main VPC is admitted (the attempt token is the real gate; this is defence in depth).
    const nlbSg = new ec2.SecurityGroup(this, 'NlbSg', {
      vpc: props.vpc,
      description: 'Attempt API NLB: HTTPS from the runner endpoint, to the internal ALB only',
      allowAllOutbound: false,
    });
    nlbSg.addIngressRule(
      ec2.Peer.ipv4(props.runnerCidr),
      ec2.Port.tcp(443),
      'HTTPS from the runner VPC endpoint (PrivateLink)',
    );
    nlbSg.addEgressRule(albSg, ec2.Port.tcp(443), 'To the internal ALB');
    albSg.addIngressRule(nlbSg, ec2.Port.tcp(443), 'HTTPS from the NLB only');
    this.albSg = albSg;
    this.loadBalancer = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: false,
      securityGroup: albSg,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      dropInvalidHeaderFields: true,
      desyncMitigationMode: elbv2.DesyncMitigationMode.STRICTEST,
      deletionProtection: props.retainData,
      idleTimeout: Duration.seconds(60),
    });
    this.loadBalancer.logAccessLogs(props.accessLogs, 'attempt-alb');

    this.targetGroup = new elbv2.ApplicationTargetGroup(this, 'ApiTargets', {
      vpc: props.vpc,
      port: 8080,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: { path: '/healthz', healthyHttpCodes: '200' },
    });
    const listener = this.loadBalancer.addListener('Https', {
      port: 443,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      open: false,
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      certificates: [acm.Certificate.fromCertificateArn(this, 'Cert', props.certificateArn)],
      defaultAction: elbv2.ListenerAction.fixedResponse(404, {
        contentType: 'text/plain',
        messageBody: 'Not found',
      }),
    });
    new elbv2.ApplicationListenerRule(this, 'AttemptRoute', {
      listener,
      priority: 10,
      conditions: [elbv2.ListenerCondition.pathPatterns([ATTEMPT_API_PATH])],
      action: elbv2.ListenerAction.forward([this.targetGroup]),
    });

    const nlb = new elbv2.NetworkLoadBalancer(this, 'Nlb', {
      vpc: props.vpc,
      internetFacing: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [nlbSg],
      crossZoneEnabled: true,
      deletionProtection: props.retainData,
    });
    nlb.addListener('Tcp', {
      port: 443,
      protocol: elbv2.Protocol.TCP,
      defaultAction: elbv2.NetworkListenerAction.forward([
        new elbv2.NetworkTargetGroup(this, 'AlbTarget', {
          vpc: props.vpc,
          port: 443,
          protocol: elbv2.Protocol.TCP,
          targetType: elbv2.TargetType.ALB,
          targets: [new targets.AlbListenerTarget(listener)],
        }),
      ]),
    });

    const service = new ec2.VpcEndpointService(this, 'Service', {
      vpcEndpointServiceLoadBalancers: [nlb],
      acceptanceRequired: false,
      allowedPrincipals: [new iam.ArnPrincipal(`arn:aws:iam::${account}:root`)],
    });

    this.endpointSg = new ec2.SecurityGroup(this, 'EndpointSg', {
      vpc: props.runnerVpc,
      description: 'Attempt API endpoint in the runner VPC: HTTPS from the runner VPC only',
      allowAllOutbound: false,
    });
    this.endpointSg.addIngressRule(
      ec2.Peer.ipv4(props.runnerCidr),
      ec2.Port.tcp(443),
      'HTTPS from runner tasks',
    );
    const endpoint = new ec2.InterfaceVpcEndpoint(this, 'Endpoint', {
      vpc: props.runnerVpc,
      service: new ec2.InterfaceVpcEndpointService(service.vpcEndpointServiceName, 443),
      subnets: { subnetGroupName: 'endpoints' },
      securityGroups: [this.endpointSg],
      privateDnsEnabled: false,
      open: false,
    });
    const zone = new r53.PrivateHostedZone(this, 'Zone', {
      zoneName: props.hostName,
      vpc: props.runnerVpc,
    });
    new r53.ARecord(this, 'Alias', {
      zone,
      target: r53.RecordTarget.fromAlias(new r53t.InterfaceVpcEndpointTarget(endpoint)),
    });
  }

  /** The internal ALB may reach the API tasks on their port. */
  public allowTo(target: ec2.ISecurityGroup, port: number): void {
    this.albSg.addEgressRule(target, ec2.Port.tcp(port), 'ALB to API');
    // The ingress half only: allowFrom would add the egress again, and where the target lives in
    // another stack CDK cannot see the first one and keeps both.
    target.addIngressRule(this.albSg, ec2.Port.tcp(port), 'Attempt ALB to API');
  }
}
