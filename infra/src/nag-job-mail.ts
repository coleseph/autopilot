import { RESOURCE_SCOPED, res, type Ack } from './nag-ack.js';

/** The accepted cdk-nag findings of the job mail stack (T-1014). */
export const JOB_MAIL_ACKNOWLEDGEMENTS: readonly Ack[] = [
  {
    path: 'Gate/Role',
    ids: (c) => [
      res('*'), // ec2:CreateNetworkInterface and friends: Lambda VPC attachment, no resource-level ARNs
      res(`${c.arnOf('Gate/Logs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Sorter/TaskRole',
    ids: (c) => [
      res(`${c.arnOf('Store/Bucket')}/*`), // every message, and only in this bucket
      res(`${c.arnOf('Store/Bucket')}/application/*`), // way 1, written anew by the clean-up
      res(`${c.arnOf('Store/Bucket')}/text/*`), // the text version for the forwarder (T-1016)
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Sorter/ExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`${c.arnOf('Sorter/Logs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Forwarder/TaskRole',
    ids: (c) => [
      res(`${c.arnOf('Store/Bucket')}/application/*`), // way 1 mail to read and delete
      res(`${c.arnOf('Store/Bucket')}/text/*`), // the text versions
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Forwarder/ExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`${c.arnOf('Forwarder/Logs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'JobMail/Task',
    ids: () => ['AwsSolutions::AwsSolutions-ECS2'],
    reason:
      'The variables in the clear are names, a domain and an address of the database. Both secrets are injected ' +
      'by the execution role (test/job-mail-service.test.ts).',
  },
  {
    path: 'JobMailForward/Task',
    ids: () => ['AwsSolutions::AwsSolutions-ECS2'],
    reason:
      'The variables in the clear are names, a domain, an address of ours and the address of the database. The ' +
      'trip key is injected by the execution role (test/job-mail-forward-service.test.ts).',
  },
  {
    path: 'Gate/AddressKey',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'Closed addresses exist only as hashes under this key, so that nobody ever gets one again. A new key ' +
      'would forget them all, and every open address with them. It never rotates (docs/runbooks/inbound-mail.md).',
  },
  {
    path: 'MessageKey',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'Hashes of messages and senders only count duplicates and limits. The key may be replaced by hand, and the ' +
      'only effect is that the counts start again. Only the sorter reads it (T-1017, Security).',
  },
  {
    path: 'Forward/TripKey',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'The mark on a forward and the hash of a mailbox only tell our own forward from new mail. A new key makes ' +
      'the forwards of the last 30 days count as new mail once; it may be replaced by hand (T-1016 section 7).',
  },
  {
    path: 'Store/Bucket',
    ids: () => ['AwsSolutions::AwsSolutions-S1'],
    reason:
      'An access log would outlive the mail and show when a person gets replies. CloudTrail records every use of ' +
      'the bucket key, and any role but the two mail services pages (docs/design/T-1013.md section 3.2).',
  },
  {
    path: 'Copies/Bucket',
    ids: () => ['AwsSolutions::AwsSolutions-S1'],
    reason:
      'An access log would outlive the copy and show when a person reads a reply. CloudTrail records every use ' +
      'of the copy key, and any role but the API or the mail service pages (docs/design/T-1013.md section 5).',
  },
  {
    path: 'Copies/SorterPolicy',
    ids: (c) => [res(`${c.arnOf('Copies/Bucket')}/*`)], // every copy, and only in this bucket
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Copies/ApiPolicy',
    ids: (c) => [res(`${c.arnOf('Copies/Bucket')}/*`)], // every copy, and only in this bucket
    reason: RESOURCE_SCOPED,
  },
];
