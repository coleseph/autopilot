import { Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import type * as logs from 'aws-cdk-lib/aws-logs';
import type * as sns from 'aws-cdk-lib/aws-sns';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { NotifyMail } from '../constructs/mail.js';
import { SecretReadAlarm } from '../constructs/secret-read-alarm.js';
import { taskRoleName } from '../org-guardrails.js';

export interface MailStackProps extends StackProps {
  readonly config: EnvConfig;
  readonly alarmTopic: sns.ITopic;
  readonly secretsKey: kms.IKey;
  readonly trailLogGroup: logs.ILogGroup;
}

/**
 * Notification email (T-717 part 5). Its own stack because the platform stack is at CloudFormation's
 * 500-resource limit, and so the platform never depends on it: this stack depends on the platform
 * (the alarm topic and the secrets key) and attaches its grants to the workers task role by its
 * fixed name, which puts the policy here, not in the platform stack. Created only when the
 * environment names a sending domain.
 */
export class MailStack extends Stack {
  public readonly mail: NotifyMail;

  constructor(scope: Construct, id: string, props: MailStackProps) {
    super(scope, id, props);
    const { config } = props;
    if (config.mailDomain === undefined) throw new Error('MailStack needs config.mailDomain');
    this.mail = new NotifyMail(this, 'Mail', {
      envName: config.name,
      domain: config.mailDomain,
      alarmTopic: props.alarmTopic,
      secretsKey: props.secretsKey,
      retainData: config.retainData,
    });
    const workers = iam.Role.fromRoleName(
      this,
      'WorkersTaskRole',
      taskRoleName(config.name, 'workers'),
    );
    this.mail.grantWorkers(workers);
    // T-934: only the workers read the APNs key; anyone else is a page.
    new SecretReadAlarm(this, 'ApnsSecretRead', {
      envName: config.name,
      trailLogGroup: props.trailLogGroup,
      secretName: `autopilot/${config.name}/notify-apns`,
      allowedRole: workers,
      topic: props.alarmTopic,
      name: 'ApnsSecretReadByOther',
      description:
        'Something other than the workers read the APNs auth key. Follow docs/runbooks/native-push.md (rotate the key in the Apple developer account).',
    });
  }
}
