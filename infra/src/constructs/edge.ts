import { ArnFormat, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

/** Listener rule priority of the internal-route block; no service rule may use 1. */
export const INTERNAL_BLOCK_PRIORITY = 1;

export interface EdgeProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly accessLogs: s3.IBucket;
  readonly logKey: kms.IKey;
}

/**
 * Public entry: an internet-facing ALB that accepts only HTTPS on 443 (no port
 * 80 listener at all), protected by a regional WAF. The web app's CloudFront
 * distribution (OpenNext) gets its own global WAF when it lands.
 */
export class Edge extends Construct {
  public readonly loadBalancer: elbv2.ApplicationLoadBalancer;
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly listener: elbv2.ApplicationListener | undefined;
  public readonly webAcl: wafv2.CfnWebACL;

  constructor(scope: Construct, id: string, props: EdgeProps) {
    super(scope, id);
    const { config, vpc } = props;

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc,
      description: 'Public load balancer: HTTPS 443 from the internet',
      allowAllOutbound: false,
    });
    this.securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS from internet');

    this.loadBalancer = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: true,
      securityGroup: this.securityGroup,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      dropInvalidHeaderFields: true,
      // ASVS V4.2.1: reject ambiguous HTTP message boundaries (request smuggling), not just log them.
      desyncMitigationMode: elbv2.DesyncMitigationMode.STRICTEST,
      deletionProtection: config.retainData,
      idleTimeout: Duration.seconds(60),
    });
    this.loadBalancer.logAccessLogs(props.accessLogs, 'alb');

    if (config.certificateArn !== undefined) {
      this.listener = this.loadBalancer.addListener('Https', {
        port: 443,
        protocol: elbv2.ApplicationProtocol.HTTPS,
        open: false,
        sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
        certificates: [acm.Certificate.fromCertificateArn(this, 'Cert', config.certificateArn)],
        defaultAction: elbv2.ListenerAction.fixedResponse(503, {
          contentType: 'text/plain',
          messageBody: 'Service not deployed',
        }),
      });
      // The attempt API for the Auto runner (T-409) is internal only: the one-time attempt token
      // is its credential, so it must never be reachable from the internet. This rule wins over
      // every service rule added later (priority 1), whatever the host or the target group.
      new elbv2.ApplicationListenerRule(this, 'BlockInternalRoutes', {
        listener: this.listener,
        priority: INTERNAL_BLOCK_PRIORITY,
        conditions: [elbv2.ListenerCondition.pathPatterns(['/v1/internal/*'])],
        action: elbv2.ListenerAction.fixedResponse(404, {
          contentType: 'text/plain',
          messageBody: 'Not found',
        }),
      });
    }

    this.webAcl = this.createWebAcl(config.name, employerSignInRule(config));
    new wafv2.CfnWebACLAssociation(this, 'WebAclAssociation', {
      resourceArn: this.loadBalancer.loadBalancerArn,
      webAclArn: this.webAcl.attrArn,
    });

    this.enableWafLogging(config, props.logKey);
  }

  private createWebAcl(
    envName: string,
    extra: wafv2.CfnWebACL.RuleProperty | undefined,
  ): wafv2.CfnWebACL {
    return new wafv2.CfnWebACL(this, 'WebAcl', {
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: metric(`autopilot-${envName}-alb`),
      rules: [
        // Belt and braces with the listener rule (T-409): the attempt API is never public. Decode
        // and normalise first so `%2F`, `..` and case tricks cannot slip past the prefix match.
        {
          name: 'BlockInternalPaths',
          priority: 5,
          action: { block: {} },
          statement: {
            byteMatchStatement: {
              searchString: '/v1/internal/',
              fieldToMatch: { uriPath: {} },
              positionalConstraint: 'CONTAINS',
              textTransformations: [
                { priority: 0, type: 'URL_DECODE' },
                { priority: 1, type: 'LOWERCASE' },
                { priority: 2, type: 'NORMALIZE_PATH' },
              ],
            },
          },
          visibilityConfig: metric('BlockInternalPaths'),
        },
        managedRule('AWSManagedRulesAmazonIpReputationList', 0),
        managedRule('AWSManagedRulesCommonRuleSet', 1),
        managedRule('AWSManagedRulesKnownBadInputsRuleSet', 2),
        managedRule('AWSManagedRulesSQLiRuleSet', 3),
        {
          name: 'RateLimitPerIp',
          priority: 10,
          action: { block: {} },
          statement: { rateBasedStatement: { limit: 2000, aggregateKeyType: 'IP' } },
          visibilityConfig: metric('RateLimitPerIp'),
        },
        ...(extra === undefined ? [] : [extra]),
      ],
    });
  }

  private enableWafLogging(config: EnvConfig, logKey: kms.IKey): void {
    // WAF requires the log group name to start with aws-waf-logs-.
    const wafLogs = new logs.LogGroup(this, 'WafLogs', {
      logGroupName: `aws-waf-logs-autopilot-${config.name}`,
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: logKey,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    new wafv2.CfnLoggingConfiguration(this, 'WafLogging', {
      resourceArn: this.webAcl.attrArn,
      // WAF wants the bare log-group ARN, without the trailing ':*'.
      logDestinationConfigs: [
        Stack.of(this).formatArn({
          service: 'logs',
          resource: 'log-group',
          resourceName: wafLogs.logGroupName,
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
        }),
      ],
      redactedFields: [
        { singleHeader: { Name: 'authorization' } },
        { singleHeader: { Name: 'cookie' } },
      ],
    });
  }

  /** Let the load balancer reach one service security group on its port. */
  public allowTo(target: ec2.ISecurityGroup, port: number, description: string): void {
    this.securityGroup.addEgressRule(target, ec2.Port.tcp(port), description);
    target.addIngressRule(this.securityGroup, ec2.Port.tcp(port), description);
  }
}

/** T-965 part 5: requests per IP to the employer sign-in pages per five minutes, before WAF blocks. */
export const EMPLOYER_SIGN_IN_LIMIT = 100;

/**
 * T-965 part 5 (AB-21): sign-in on `employers.<domain>` gets its own, tighter per-IP limit at the
 * edge, ahead of the employer API's own `employer_auth` class. Present only where the employer
 * product is configured.
 */
function employerSignInRule(config: EnvConfig): wafv2.CfnWebACL.RuleProperty | undefined {
  const domain = config.services.domain;
  if (config.services.employer === undefined || domain === undefined) return undefined;
  const lower = [{ priority: 0, type: 'LOWERCASE' }];
  return {
    name: 'EmployerSignInPerIp',
    priority: 11,
    action: { block: {} },
    statement: {
      rateBasedStatement: {
        limit: EMPLOYER_SIGN_IN_LIMIT,
        aggregateKeyType: 'IP',
        scopeDownStatement: {
          andStatement: {
            statements: [
              {
                byteMatchStatement: {
                  searchString: `employers.${domain}`,
                  fieldToMatch: { singleHeader: { Name: 'host' } },
                  positionalConstraint: 'EXACTLY',
                  textTransformations: lower,
                },
              },
              {
                byteMatchStatement: {
                  searchString: '/auth/',
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'STARTS_WITH',
                  textTransformations: [
                    { priority: 0, type: 'URL_DECODE' },
                    { priority: 1, type: 'LOWERCASE' },
                    { priority: 2, type: 'NORMALIZE_PATH' },
                  ],
                },
              },
            ],
          },
        },
      },
    },
    visibilityConfig: metric('EmployerSignInPerIp'),
  };
}

function metric(name: string): wafv2.CfnWebACL.VisibilityConfigProperty {
  return { metricName: name, cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true };
}

function managedRule(name: string, priority: number): wafv2.CfnWebACL.RuleProperty {
  return {
    name,
    priority,
    overrideAction: { none: {} },
    statement: { managedRuleGroupStatement: { vendorName: 'AWS', name } },
    visibilityConfig: metric(name),
  };
}
