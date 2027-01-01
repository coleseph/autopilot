/** The parts of an accepted cdk-nag finding (nag.ts holds the list). */
import { GUEST_OBJECT_PREFIX } from './constructs/storage.js';

export interface Ack {
  /** Construct path below the stack, e.g. `Edge/Sg`. A trailing `*` matches one path segment by prefix. */
  readonly path: string;
  /** Rule id, or granular finding ids built from the stack (logical ids, account, region). */
  readonly ids: (ctx: Ctx) => string[];
  readonly reason: string;
  readonly only?: 'dev' | 'prod';
}

export interface Ctx {
  readonly account: string;
  readonly region: string;
  readonly envName: string;
  /** Account of the previous environment in the promotion order, once configured. */
  readonly previousAccount: string | undefined;
  /** `<LogicalId.Arn>` for the construct at this path, as cdk-nag prints it. */
  readonly arnOf: (path: string) => string;
  /**
   * The same ARN as the platform stack's own resources see it when the construct lives in a nested
   * stack: `<NestedStackLogicalId.Outputs.Name>`, the output CDK creates for the reference.
   */
  readonly arnFromParent: (path: string) => string;
}

const IAM5 = 'AwsSolutions::AwsSolutions-IAM5';
export const IAM4 = 'AwsSolutions::AwsSolutions-IAM4';
export const res = (r: string): string => `${IAM5}[Resource::${r}]`;

/** T-863: delete every version of visitors' files, in the two buckets that can hold them. */
export const guestFiles = (c: Ctx): string[] =>
  ['Storage/Documents', 'Storage/Quarantine'].map((b) =>
    res(`${c.arnOf(b)}/${GUEST_OBJECT_PREFIX}*`),
  );

export const RESOURCE_SCOPED =
  'Actions are listed explicitly (no action wildcards; test/policy.test.ts enforces this). The wildcard is ' +
  'only in the resource: objects in one bucket, streams in one log group, repositories under autopilot/, ' +
  'CDK bootstrap roles of this account and region, or an API that has no resource-level permissions.';
