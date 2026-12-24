import { Stack, Tags } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

/** The only Session Manager document break-glass may start: a port forward, never a shell. */
export const BASTION_SESSION_DOCUMENT = 'AWS-StartPortForwardingSessionToRemoteHost';
export const BASTION_TAG = { key: 'autopilot:role', value: 'breakglass-bastion' } as const;

export interface BastionProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  /** The database's security group: the bastion may reach it on 5432 and nothing else. */
  readonly databaseSecurityGroup: ec2.ISecurityGroup;
}

/**
 * The network path for break-glass (docs/design/T-512.md section 6, CO-15). A small instance in an
 * `app` subnet with no inbound rule at all: the only way in is an SSM Session Manager port forward
 * to the database, through the VPC's SSM endpoints. It holds no database credential and no role
 * beyond the SSM agent's channel, so the forward is just a TCP path; the session still has to sign
 * in as `autopilot_breakglass_login` with an IAM token, which only the break-glass role can mint.
 */
export class Bastion extends Construct {
  public readonly instance: ec2.Instance;
  public readonly role: iam.Role;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: BastionProps) {
    super(scope, id);
    const { config, vpc } = props;

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc,
      description: 'Break-glass bastion: no inbound; HTTPS to VPC endpoints and Postgres only',
      allowAllOutbound: false,
    });
    this.securityGroup.addEgressRule(
      ec2.Peer.ipv4(config.vpcCidr),
      ec2.Port.tcp(443),
      'SSM agent to the VPC interface endpoints',
    );
    this.securityGroup.addEgressRule(
      props.databaseSecurityGroup,
      ec2.Port.tcp(5432),
      'Postgres for the port forward',
    );

    // The SSM agent's own channel, and nothing else. These actions have no resource type.
    const role = (this.role = new iam.Role(this, 'InstanceRole', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      description: 'Break-glass bastion: SSM agent channel only; no data, key or database access',
    }));
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'SsmAgentChannel',
        actions: [
          'ssm:UpdateInstanceInformation',
          'ssmmessages:CreateControlChannel',
          'ssmmessages:CreateDataChannel',
          'ssmmessages:OpenControlChannel',
          'ssmmessages:OpenDataChannel',
          'ec2messages:AcknowledgeMessage',
          'ec2messages:DeleteMessage',
          'ec2messages:FailMessage',
          'ec2messages:GetEndpoint',
          'ec2messages:GetMessages',
          'ec2messages:SendReply',
        ],
        resources: ['*'],
      }),
    );

    this.instance = new ec2.Instance(this, 'Instance', {
      vpc,
      vpcSubnets: { subnetGroupName: 'app' },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.NANO),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({
        cpuType: ec2.AmazonLinuxCpuType.ARM_64,
      }),
      securityGroup: this.securityGroup,
      role,
      requireImdsv2: true,
      associatePublicIpAddress: false,
      detailedMonitoring: true,
      disableApiTermination: config.retainData,
      ebsOptimized: true,
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: ec2.BlockDeviceVolume.ebs(8, {
            encrypted: true,
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            deleteOnTermination: true,
          }),
        },
      ],
    });
    Tags.of(this.instance).add(BASTION_TAG.key, BASTION_TAG.value);
  }

  /**
   * Lets the break-glass role open a port forward through this instance and end or resume only its
   * own sessions. No shell document, no other instance, no Describe calls.
   */
  grantPortForward(grantee: iam.IRole): void {
    const { account, region } = Stack.of(this);
    grantee.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BastionPortForwardOnly',
        actions: ['ssm:StartSession'],
        resources: [
          `arn:aws:ec2:${region}:${account}:instance/${this.instance.instanceId}`,
          `arn:aws:ssm:${region}::document/${BASTION_SESSION_DOCUMENT}`,
        ],
        conditions: { BoolIfExists: { 'ssm:SessionDocumentAccessCheck': 'true' } },
      }),
    );
    grantee.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'OwnSessionsOnly',
        actions: ['ssm:TerminateSession', 'ssm:ResumeSession'],
        resources: [`arn:aws:ssm:${region}:${account}:session/*`],
        conditions: {
          StringLike: { 'ssm:resourceTag/aws:ssmmessages:session-id': ['${aws:userid}'] },
        },
      }),
    );
  }
}
