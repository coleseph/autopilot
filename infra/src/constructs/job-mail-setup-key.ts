import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import type * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { taskRoleName } from '../org-guardrails.js';
import { KeyUseAlarm } from './key-use-alarm.js';

/** Gmail's code is shown at most a few times an hour per person; this many opens in an hour is not a person. */
const API_DECRYPTS_PER_HOUR = 100;

interface JobMailSetupKeyProps {
  readonly envName: string;
  readonly alarmTopic: sns.ITopic;
  readonly trailLogGroup: logs.ILogGroup;
  readonly retainData: boolean;
}

/**
 * The key that seals Gmail's confirmation code (T-1017, T-1013 section 8, ADR-0043). One key of its own,
 * apart from the mail key, the copy key and the address key. The mail service makes a data key for one
 * set-up and cannot open it; the API opens it for the person whose set-up it is, once. Nothing else may
 * use it, and an alarm pages when anything does. Policies are attached from the job mail stack.
 */
export class JobMailSetupKey extends Construct {
  public readonly key: kms.Key;
  /** The mail service's right: make a data key for one set-up. */
  public readonly sorterPolicy: iam.ManagedPolicy;
  /** The API's right: open a data key for its context. */
  public readonly apiPolicy: iam.ManagedPolicy;

  constructor(scope: Construct, id: string, props: JobMailSetupKeyProps) {
    super(scope, id);
    const { envName } = props;
    this.key = new kms.Key(this, 'Key', {
      alias: `alias/autopilot/${envName}/job-mail-setup`,
      description: `Autopilot ${envName}: Gmail's forwarding confirmation code, sealed until shown once`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy: props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    const context = { StringEquals: { 'kms:EncryptionContext:purpose': 'job_mail_setup' } };
    this.sorterPolicy = new iam.ManagedPolicy(this, 'SorterPolicy', {
      description: 'Mail service: seal a Gmail confirmation code; cannot open one',
      statements: [
        new iam.PolicyStatement({
          sid: 'SetupMakeKey',
          actions: ['kms:GenerateDataKey'],
          resources: [this.key.keyArn],
          conditions: context,
        }),
      ],
    });
    this.apiPolicy = new iam.ManagedPolicy(this, 'ApiPolicy', {
      description: 'API: open a Gmail confirmation code for its owner; nothing else',
      statements: [
        new iam.PolicyStatement({
          sid: 'SetupOpenKey',
          actions: ['kms:Decrypt'],
          resources: [this.key.keyArn],
          conditions: context,
        }),
      ],
    });
    this.alarms(props);
  }

  private alarms({ envName, alarmTopic, trailLogGroup }: JobMailSetupKeyProps): void {
    const role = (service: string, name: string) =>
      iam.Role.fromRoleName(this, name, taskRoleName(envName, service));
    const base = { envName, trailLogGroup, dataKey: this.key, topic: alarmTopic };
    new KeyUseAlarm(this, 'DecryptByOther', {
      ...base,
      name: 'JobMailSetupKeyOpenedByOther',
      threshold: 1,
      exceptRole: role('api', 'ApiRole'),
      exceptAwsServices: true,
      eventNames: ['Decrypt'],
      description:
        'Page: something other than the API opened the Gmail set-up key. Follow docs/runbooks/inbound-mail.md.',
    });
    new KeyUseAlarm(this, 'MadeByOther', {
      ...base,
      name: 'JobMailSetupKeyMadeByOther',
      threshold: 1,
      exceptRole: role('mail-workers', 'MailRole'),
      exceptAwsServices: true,
      eventNames: ['GenerateDataKey'],
      description:
        'Page: something other than the mail service made a key under the Gmail set-up key. Follow docs/runbooks/inbound-mail.md.',
    });
    new KeyUseAlarm(this, 'ManyOpens', {
      ...base,
      name: 'JobMailSetupKeyManyOpens',
      threshold: API_DECRYPTS_PER_HOUR,
      role: role('api', 'ApiRoleMany'),
      eventNames: ['Decrypt'],
      description:
        'Page: the API opened an unusual number of Gmail codes in an hour. Follow docs/runbooks/inbound-mail.md.',
    });
  }
}
