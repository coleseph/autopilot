import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';

/**
 * The app images (built from this repo), the mirrored ClamAV image the `scanner` service runs, and
 * the Auto runner (CO-17), which the platform stack's one-attempt task definition runs.
 */
export const IMAGE_NAMES = [
  'api',
  'workers',
  'web',
  // T-965 part 5: the employer web app; the employer API runs from the api image.
  'employer',
  'admin',
  'clamav',
  'runner',
] as const;
export type ImageName = (typeof IMAGE_NAMES)[number];

/** Digest of one image, `sha256:<64 hex>`: tasks never reference a tag (T-702 section 4). */
export type ImageDigests = Readonly<Record<ImageName, string>>;

const DIGEST = /^sha256:[0-9a-f]{64}$/u;

/** Parses the `images` context value (JSON map name to digest); refuses anything but digests. */
export function parseImageDigests(raw: unknown): ImageDigests {
  const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (typeof value !== 'object' || value === null) throw new Error('images must be a JSON object');
  const out: Partial<Record<ImageName, string>> = {};
  for (const name of IMAGE_NAMES) {
    const digest = (value as Record<string, unknown>)[name];
    if (typeof digest !== 'string' || !DIGEST.test(digest))
      throw new Error(`images.${name} must be a sha256 digest (no tags)`);
    out[name] = digest;
  }
  return out as ImageDigests;
}

export interface RegistryProps {
  readonly envName: string;
  readonly key: kms.IKey;
  readonly retainData: boolean;
}

/**
 * One ECR repository per image under `autopilot/` (the execution roles are scoped to
 * `repository/autopilot/*`). Tags are immutable and images are scanned on push; services and the
 * migrate task reference an image by digest only.
 */
export class Registry extends Construct {
  public readonly repositories: Record<ImageName, ecr.Repository>;
  private readonly key: kms.IKey;

  constructor(scope: Construct, id: string, props: RegistryProps) {
    super(scope, id);
    this.key = props.key;
    const entries = IMAGE_NAMES.map(
      (name) =>
        [
          name,
          new ecr.Repository(this, name, {
            repositoryName: `autopilot/${name}`,
            imageTagMutability: ecr.TagMutability.IMMUTABLE,
            imageScanOnPush: true,
            encryption: ecr.RepositoryEncryption.KMS,
            encryptionKey: props.key,
            removalPolicy: props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
            emptyOnDelete: !props.retainData,
            lifecycleRules: [
              {
                rulePriority: 1,
                description: 'Expire untagged images after 7 days',
                tagStatus: ecr.TagStatus.UNTAGGED,
                maxImageAge: Duration.days(7),
              },
              {
                rulePriority: 2,
                description: 'Keep the last 30 images',
                tagStatus: ecr.TagStatus.ANY,
                maxImageCount: 30,
              },
            ],
          }),
        ] as const,
    );
    this.repositories = Object.fromEntries(entries) as Record<ImageName, ecr.Repository>;
  }

  /**
   * Lets the next environment's deploy role pull these images, so promotion copies by digest instead
   * of rebuilding (T-702 section 9). The principal is the account root narrowed by `aws:PrincipalArn`,
   * so the policy is valid before that role exists; no other role in that account, and no push, is
   * allowed. The repositories use a customer key, so the same role may decrypt with it, only through ECR
   * in this region (`kms:ViaService`): it can't read the key's other data.
   */
  public allowPromotionTo(account: string, deployRoleName: string): void {
    const role = `arn:aws:iam::${account}:role/${deployRoleName}`;
    this.key.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PromotionDecryptViaEcr',
        principals: [new iam.AccountPrincipal(account)],
        actions: ['kms:Decrypt', 'kms:DescribeKey'],
        resources: ['*'],
        conditions: {
          ArnEquals: { 'aws:PrincipalArn': role },
          StringEquals: { 'kms:ViaService': `ecr.${Stack.of(this).region}.amazonaws.com` },
        },
      }),
    );
    for (const repo of Object.values(this.repositories)) {
      repo.addToResourcePolicy(
        new iam.PolicyStatement({
          sid: 'PromotionPull',
          principals: [new iam.AccountPrincipal(account)],
          actions: [
            'ecr:BatchCheckLayerAvailability',
            'ecr:BatchGetImage',
            'ecr:DescribeImages',
            'ecr:GetDownloadUrlForLayer',
          ],
          conditions: {
            ArnEquals: { 'aws:PrincipalArn': role },
          },
        }),
      );
    }
  }

  /** `<repo uri>@sha256:...` for a task definition. */
  public imageRef(name: ImageName, digest: string): string {
    return `${this.repositories[name].repositoryUri}@${digest}`;
  }
}
