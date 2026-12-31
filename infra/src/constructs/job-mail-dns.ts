import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';
import { forwardingHost } from '@autopilot/inbox/job-mail';

/** Employers' mail servers find ours through this MX (SES receiving in the stack's region). */
const inboundHost = (region: string): string => `inbound-smtp.${region}.amazonaws.com`;

interface JobMailDnsProps {
  readonly envName: string;
  readonly domain: string;
}

/**
 * The mail domain (T-1013 section 9). It is permanent: employers keep an address for years, and
 * whoever held a lapsed domain would read every later reply. So the zone is always retained, DNSSEC
 * is on, and `infra/org/job-mail-domain.scp.json` denies deleting either.
 *
 * Mail only comes in here. Neither host sends, and the records say so (SPF `-all`, DMARC reject),
 * or anyone could write as `jane.doe.…@<mail domain>`. Forwards go out from `fwd.`, which T-1016 adds.
 */
export class JobMailDns extends Construct {
  public readonly zone: route53.PublicHostedZone;
  public readonly identity: ses.EmailIdentity;

  constructor(scope: Construct, id: string, props: JobMailDnsProps) {
    super(scope, id);
    const { domain, envName } = props;

    this.zone = new route53.PublicHostedZone(this, 'Zone', {
      zoneName: domain,
      comment: `Autopilot ${envName}: employers' replies (T-1013). Never delete.`,
    });
    this.zone.applyRemovalPolicy(RemovalPolicy.RETAIN);

    this.sign(envName);

    // SES receives for a verified domain and the hosts below it. The DKIM records prove that the domain
    // is ours, but nothing is signed: a signature would let whoever may send from this account write
    // as an address of a person and pass DMARC.
    this.identity = new ses.EmailIdentity(this, 'Identity', {
      identity: ses.Identity.publicHostedZone(this.zone),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
      dkimSigning: false,
    });

    this.records(domain);

    new CfnOutput(this, 'NameServers', {
      description: 'Set these at the registrar, or as NS records in the parent zone',
      value: Stack.of(this).toJsonString(this.zone.hostedZoneNameServers),
    });
  }

  /** DNSSEC, so that nobody on the way can answer for the domain. */
  private sign(envName: string): void {
    const { account } = Stack.of(this);
    // DNSSEC needs an asymmetric P-256 key in us-east-1, which KMS cannot rotate.
    const signing = new kms.Key(this, 'ZoneSigningKey', {
      alias: `alias/autopilot/${envName}/job-mail-dnssec`,
      description: `Autopilot ${envName}: DNSSEC of the job mail domain`,
      keySpec: kms.KeySpec.ECC_NIST_P256,
      keyUsage: kms.KeyUsage.SIGN_VERIFY,
      pendingWindow: Duration.days(30),
      removalPolicy: RemovalPolicy.RETAIN,
    });
    signing.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowRoute53ToSignTheZone',
        principals: [new iam.ServicePrincipal('dnssec-route53.amazonaws.com')],
        actions: ['kms:DescribeKey', 'kms:GetPublicKey', 'kms:Sign'],
        resources: ['*'],
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: { 'aws:SourceArn': 'arn:aws:route53:::hostedzone/*' },
        },
      }),
    );
    signing.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowRoute53ToGrantItself',
        principals: [new iam.ServicePrincipal('dnssec-route53.amazonaws.com')],
        actions: ['kms:CreateGrant'],
        resources: ['*'],
        conditions: {
          Bool: { 'kms:GrantIsForAWSResource': true },
          StringEquals: { 'aws:SourceAccount': account },
        },
      }),
    );
    const ksk = new route53.CfnKeySigningKey(this, 'KeySigningKey', {
      hostedZoneId: this.zone.hostedZoneId,
      keyManagementServiceArn: signing.keyArn,
      name: `autopilot_${envName}_job_mail`,
      status: 'ACTIVE',
    });
    new route53.CfnDNSSEC(this, 'Dnssec', {
      hostedZoneId: this.zone.hostedZoneId,
    }).addResourceDependency(ksk);
  }

  private records(domain: string): void {
    const { region } = Stack.of(this);
    for (const [name, host] of [
      ['Application', domain],
      ['Forwarding', forwardingHost(domain)],
    ] as const) {
      new route53.MxRecord(this, `${name}Mx`, {
        zone: this.zone,
        recordName: host,
        values: [{ hostName: inboundHost(region), priority: 10 }],
      });
      new route53.TxtRecord(this, `${name}Spf`, {
        zone: this.zone,
        recordName: host,
        values: ['v=spf1 -all'],
      });
    }
    new route53.TxtRecord(this, 'Dmarc', {
      zone: this.zone,
      recordName: `_dmarc.${domain}`,
      values: ['v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s'],
    });
  }
}
