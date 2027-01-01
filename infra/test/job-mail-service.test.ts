/** T-1014 part 3: the mail service. What it runs, what it may do, how many tasks, and what pages. */
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
// Deploy-time contract test, as services.test.ts: it reads the process's own boot validation.
// eslint-disable-next-line no-restricted-imports
import { loadMailConfig } from '../../apps/workers/src/inbound/config.js';
import { JOB_MAIL_SORTER_LOGIN } from '../src/constructs/job-mail-sorter-access.js';
import { MAIL_SCALING } from '../src/constructs/job-mail-service.js';
import { asArray, build, SERVICES_CONTEXT } from './helpers.js';

const DOMAIN = 'replies.example';
const prodContext = {
  prodDomain: 'example.test',
  prodAdminCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/44444444-4444-4444-4444-444444444444',
  prodCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/55555555-5555-5555-5555-555555555555',
  prodWorkosClientId: 'client_prod',
  prodWorkosStaffOrgId: 'org_prod',
  prodStaffEmailDomain: 'example.test',
};
const { prod, dev } = build({
  ...SERVICES_CONTEXT,
  ...prodContext,
  prodJobMailDomain: DOMAIN,
}).stacks;
if (prod.services === undefined || prod.jobMail === undefined || dev.services === undefined)
  throw new Error('stacks not built');
const services = Template.fromStack(prod.services);
const access = Template.fromStack(prod.jobMail);
const withoutDomain = Template.fromStack(dev.services);

interface Container {
  Command: string[];
  ReadonlyRootFilesystem: boolean;
  Environment: { Name: string; Value: unknown }[];
  Secrets: { Name: string; ValueFrom: unknown }[];
}
const task = Object.values(services.findResources('AWS::ECS::TaskDefinition'))
  .map(
    (r) => (r as { Properties: { Family: string; ContainerDefinitions: [Container] } }).Properties,
  )
  .find((t) => t.Family === 'autopilot-prod-mail-workers');
const [container] = task?.ContainerDefinitions ?? [];

describe('T-1014: the mail service', () => {
  it('runs mail.js of the workers image, and only where there is a job mail domain', () => {
    expect(container?.Command).toEqual(['/app/mail.js']);
    expect(container?.ReadonlyRootFilesystem).toBe(true);
    expect(JSON.stringify(withoutDomain.toJSON())).not.toContain('mail-workers');
  });

  it('boots with exactly what the stack gives it', () => {
    const plain = Object.fromEntries(
      (container?.Environment ?? []).map((e) => [
        e.Name,
        typeof e.Value === 'string' ? e.Value : '',
      ]),
    );
    const cfg = loadMailConfig({
      ...plain,
      // References that only a deploy resolves.
      DATABASE_URL: `postgres://${JOB_MAIL_SORTER_LOGIN}@db.example:5432/autopilot`,
      JOB_MAIL_BUCKET: 'job-mail',
      JOB_MAIL_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/1/q',
      ...Object.fromEntries((container?.Secrets ?? []).map((s) => [s.Name, 'x'.repeat(64)])),
    });
    expect(cfg).toMatchObject({ ENV: 'prod', JOB_MAIL_DOMAIN: DOMAIN, LLM_MODE: 'live' });
    expect(
      JSON.stringify(container?.Environment.find((e) => e.Name === 'DATABASE_URL')?.Value),
    ).toContain(`postgres://${JOB_MAIL_SORTER_LOGIN}@`);
    expect(container?.Secrets.map((s) => s.Name).sort()).toEqual([
      'ANTHROPIC_API_KEY',
      'JOB_MAIL_ADDRESS_KEY',
      'JOB_MAIL_MESSAGE_KEY',
      'JOB_MAIL_TRIP_KEY',
    ]);
  });

  it('T-1014 AC 8: may take mail from one bucket and one queue, and has no right to send', () => {
    const statements = Object.entries(access.findResources('AWS::IAM::Policy'))
      .filter(([id]) => id.startsWith('SorterTaskRole'))
      .flatMap(
        ([, r]) =>
          (
            r as {
              Properties: {
                PolicyDocument: { Statement: { Action: string | string[]; Resource: unknown }[] };
              };
            }
          ).Properties.PolicyDocument.Statement,
      );
    expect(statements.flatMap((s) => asArray(s.Action)).sort()).toEqual([
      'kms:Decrypt',
      // The clean-up writes a way 1 message anew, so that the bucket's 21 days start again.
      'kms:GenerateDataKey',
      'rds-db:connect',
      's3:DeleteObject',
      's3:GetObject',
      's3:ListBucket',
      's3:PutObject',
      'sqs:DeleteMessage',
      'sqs:ReceiveMessage',
    ]);
    for (const s of statements)
      expect(JSON.stringify(s.Resource)).toMatch(/StoreBucket|StoreKey|StoreQueue|dbuser/u);
    expect(JSON.stringify(statements)).toContain(`/${JOB_MAIL_SORTER_LOGIN}`);
    const put = statements.find((s) => asArray(s.Action).includes('s3:PutObject'));
    expect(JSON.stringify(put?.Resource)).toContain('/application/*');
    // The name that the key alarm spares.
    access.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'autopilot-prod-mail-workers-task',
    });
    // Nothing is added to its roles from the services stack.
    for (const id of Object.keys(services.findResources('AWS::IAM::Policy')))
      expect(id).not.toMatch(/JobMail/u);
  });

  it('T-1014 AC 3: pages when the hourly clean-up stops, and when a message needs a person', () => {
    for (const [line, comparison, missing] of [
      ['job mail needs a look', 'GreaterThanThreshold', 'notBreaching'],
      ['job mail tidied', 'LessThanThreshold', 'breaching'],
    ] as const) {
      const [filter] = Object.values(
        services.findResources('AWS::Logs::MetricFilter', {
          Properties: { FilterPattern: `"${line}"` },
        }),
      ) as { Properties: { MetricTransformations: [{ MetricName: string }] } }[];
      services.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: filter?.Properties.MetricTransformations[0].MetricName,
        ComparisonOperator: comparison,
        TreatMissingData: missing,
        AlarmActions: Match.anyValue(),
      });
    }
  });

  it('T-1014 AC 9: one to six tasks by the age of the oldest message, long before the page', () => {
    services.hasResourceProperties('AWS::ApplicationAutoScaling::ScalableTarget', {
      MinCapacity: 1,
      MaxCapacity: 6,
      ResourceId: Match.anyValue(),
    });
    // Two more tasks within a minute, so that a burst never reaches one minute (T-1013 section 3.3).
    services.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'ApproximateAgeOfOldestMessage',
      Threshold: MAIL_SCALING.outAboveSeconds,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
    });
    services.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'ApproximateAgeOfOldestMessage',
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'notBreaching',
    });
  });

  it('pages when no task runs', () => {
    services.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'RunningTaskCount',
      AlarmDescription: Match.stringLikeRegexp('no mail worker'),
      TreatMissingData: 'breaching',
      AlarmActions: Match.anyValue(),
    });
  });
});
