/** T-1016 section 9: the forwarder service. What it runs, how many tasks, what it boots with, what pages. */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
// Deploy-time contract test, as job-mail-service.test.ts: it reads the process's own boot validation.
// eslint-disable-next-line no-restricted-imports
import { loadForwardConfig } from '../../apps/workers/src/forward/config.js';
import { JOB_MAIL_FORWARDER_LOGIN } from '../src/constructs/job-mail-forwarder-access.js';
import { build, SERVICES_CONTEXT } from './helpers.js';

const DOMAIN = 'replies.example';
const { prod, dev } = build({
  ...SERVICES_CONTEXT,
  prodDomain: 'example.test',
  prodAdminCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/44444444-4444-4444-4444-444444444444',
  prodCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/55555555-5555-5555-5555-555555555555',
  prodWorkosClientId: 'client_prod',
  prodWorkosStaffOrgId: 'org_prod',
  prodStaffEmailDomain: 'example.test',
  prodJobMailDomain: DOMAIN,
}).stacks;
if (prod.services === undefined || dev.services === undefined) throw new Error('stacks not built');
const services = Template.fromStack(prod.services);
const withoutDomain = Template.fromStack(dev.services);

interface Container {
  Command: string[];
  ReadonlyRootFilesystem: boolean;
  Environment: { Name: string; Value: unknown }[];
  Secrets: { Name: string }[];
}
const container = (
  Object.values(services.findResources('AWS::ECS::TaskDefinition')) as {
    Properties: { Family: string; ContainerDefinitions: Container[] };
  }[]
).find((t) => t.Properties.Family === 'autopilot-prod-mail-forwarder')?.Properties
  .ContainerDefinitions[0];

describe('T-1016: the forwarder service', () => {
  it('runs forward.js, read-only, two tasks in production, and only where there is a mail domain', () => {
    expect(container?.Command).toEqual(['/app/forward.js']);
    expect(container?.ReadonlyRootFilesystem).toBe(true);
    services.hasResourceProperties('AWS::ECS::Service', {
      ServiceName: 'autopilot-prod-mail-forwarder',
      DesiredCount: 2,
    });
    expect(JSON.stringify(withoutDomain.toJSON())).not.toContain('mail-forwarder');
  });

  it('boots with exactly what the stack gives it, and holds only the trip key', () => {
    const plain = Object.fromEntries(
      (container?.Environment ?? []).map((e) => [
        e.Name,
        typeof e.Value === 'string' ? e.Value : '',
      ]),
    );
    const cfg = loadForwardConfig({
      ...plain,
      // References that only a deploy resolves.
      DATABASE_URL: `postgres://${JOB_MAIL_FORWARDER_LOGIN}@db.example:5432/autopilot`,
      JOB_MAIL_BUCKET: 'job-mail',
      FWD_CONFIGURATION_SET: 'autopilot-prod-job-mail-forward',
      FWD_EVENT_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/1/q',
      ...Object.fromEntries((container?.Secrets ?? []).map((s) => [s.Name, 'x'.repeat(64)])),
    });
    expect(cfg).toMatchObject({ ENV: 'prod', FWD_FROM: `replies@fwd.${DOMAIN}` });
    expect(container?.Secrets.map((s) => s.Name)).toEqual(['JOB_MAIL_TRIP_KEY']);
    expect(JSON.stringify(container)).not.toMatch(/ANTHROPIC|ADDRESS_KEY|MESSAGE_KEY/u);
  });

  it('pages when it is down, when SES events cannot be read, and when SES said nothing for 26 hours', () => {
    const names = Object.values(services.findResources('AWS::CloudWatch::Alarm'))
      .map((a) => (a.Properties as { AlarmName?: string }).AlarmName ?? '')
      .filter((n) => n.includes('forward'))
      .sort();
    expect(names).toEqual([
      'autopilot-prod-job-mail-forward-events-dlq',
      'autopilot-prod-job-mail-forward-overdue',
      'autopilot-prod-job-mail-forward-silent',
      'autopilot-prod-job-mail-forward-stalled',
      'autopilot-prod-job-mail-forwarder-down',
    ]);
  });
});
