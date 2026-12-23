import { Duration } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';

/** The port the admin console listens on inside its task. */
export const ADMIN_PORT = 8090;

export interface AdminEndpointProps {
  readonly vpc: ec2.IVpc;
  /** ACM certificate for the admin host (`admin.<domain>`), terminated here. */
  readonly certificateArn: string;
  readonly accessLogs: s3.IBucket;
  readonly retainData: boolean;
}

/**
 * The support console's own load balancer (T-702 decision 11, CO-15): internal, in the private
 * subnets, HTTPS only, reachable from the SSM bastion's port forward and from nothing else. It is
 * never on the public ALB, so the console has no internet-facing path at all. The services stack
 * adds the forward rule to `listener`; `allowFrom` and `allowTo` open exactly the two hops.
 */
export class AdminEndpoint extends Construct {
  public readonly loadBalancer: elbv2.ApplicationLoadBalancer;
  public readonly listener: elbv2.ApplicationListener;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: AdminEndpointProps) {
    super(scope, id);
    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc: props.vpc,
      description: 'Internal admin ALB: HTTPS from the bastion only',
      allowAllOutbound: false,
    });
    this.loadBalancer = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: false,
      securityGroup: this.securityGroup,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      dropInvalidHeaderFields: true,
      desyncMitigationMode: elbv2.DesyncMitigationMode.STRICTEST,
      deletionProtection: props.retainData,
      idleTimeout: Duration.seconds(60),
    });
    this.loadBalancer.logAccessLogs(props.accessLogs, 'admin-alb');
    this.listener = this.loadBalancer.addListener('Https', {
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
  }

  /** The bastion (and only it) may open HTTPS to this load balancer. */
  public allowFrom(source: ec2.ISecurityGroup, description: string): void {
    this.securityGroup.addIngressRule(source, ec2.Port.tcp(443), description);
  }

  /** The load balancer may reach the admin tasks on their port. */
  public allowTo(target: ec2.ISecurityGroup): void {
    this.securityGroup.addEgressRule(target, ec2.Port.tcp(ADMIN_PORT), 'ALB to admin');
    target.addIngressRule(this.securityGroup, ec2.Port.tcp(ADMIN_PORT), 'Internal ALB to admin');
  }
}
