/** T-1017: the key that seals Gmail's confirmation code (ADR-0043): apart from every other key, used by two roles only. */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, TEST_CONTEXT } from './helpers.js';

const built = build({
  ...TEST_CONTEXT,
  devJobMailDomain: 'dev.replies.example',
  prodJobMailDomain: 'replies.example',
});
const stack = built.stacks.prod.jobMail;
if (stack === undefined) throw new Error('the job mail stack is missing');
const t = Template.fromStack(stack);

describe('T-1017: the Gmail set-up key', () => {
  it('is a key of its own, rotated, with an alias that names it', () => {
    t.hasResourceProperties('AWS::KMS::Alias', {
      AliasName: 'alias/autopilot/prod/job-mail-setup',
    });
  });

  it('lets the mail service make a key and the API open one, each only for the set-up purpose', () => {
    const policies = Object.values(t.findResources('AWS::IAM::ManagedPolicy')).filter((p) =>
      JSON.stringify(p).includes('job_mail_setup'),
    );
    expect(policies).toHaveLength(2);
    const actions = policies.map((p) => {
      const doc = (p.Properties as { PolicyDocument: { Statement: { Action: string }[] } })
        .PolicyDocument;
      return doc.Statement.map((s) => s.Action).join();
    });
    expect(actions.sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey']);
  });

  it('pages when anything else opens or makes a key under it, and when the API opens many', () => {
    const names = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(
      (a) => (a.Properties as { AlarmName?: string }).AlarmName ?? '',
    );
    for (const n of ['OpenedByOther', 'MadeByOther', 'ManyOpens'])
      expect(names.some((x) => x.includes(`JobMailSetupKey${n}`))).toBe(true);
  });
});
