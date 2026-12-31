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
    path: 'Gate/AddressKey',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'Closed addresses exist only as hashes under this key, so that nobody ever gets one again. A new key ' +
      'would forget them all, and every open address with them. It never rotates (docs/runbooks/inbound-mail.md).',
  },
  {
    path: 'Store/Bucket',
    ids: () => ['AwsSolutions::AwsSolutions-S1'],
    reason:
      'An access log would outlive the mail and show when a person gets replies. CloudTrail records every use of ' +
      'the bucket key, and any role but the two mail services pages (docs/design/T-1013.md section 3.2).',
  },
];
