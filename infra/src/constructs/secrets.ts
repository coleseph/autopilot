import { RemovalPolicy } from 'aws-cdk-lib';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

/** Third-party credentials the runtime needs. Values are set out of band (docs/runbooks/infra.md). */
export const APP_SECRET_NAMES = [
  'anthropic-api-key',
  'voyage-api-key',
  'workos-api-key',
  'google-oauth-client',
  // T-508: restricted Stripe key, webhook signing secret(s), K_billing for card fingerprint HMACs.
  'stripe-secret-key',
  'stripe-webhook-secret',
  'stripe-billing-hmac-key',
  // T-709: HMAC key for the shared store's keys (32+ random bytes; ADR-0027).
  'kv-key-secret',
  // T-991: JSON `{INVITE_CODE_KEY}`, hashes sign-up codes; the API and the admin console only.
  'invite-code-key',
  // T-717: K_notify, the HMAC key for unsubscribe tokens and email suppression hashes (32+ bytes).
  'notify-hmac-key',
  // CO-24 (AB-06): K_email_fp, the HMAC key for email fingerprints (`1:<base64>`, 32+ random bytes).
  'email-fingerprint-key',
  // T-802: signs the visitor address the web sends the API (`{"CLIENT_ASSERTION_KEYS":"1:<base64>"}`).
  // Readable by the web and API tasks only; never shared with another key (docs/design/T-802.md).
  'client-assertion-key',
  // T-714: HMAC key for the workers' crawl budget keys (32+ random bytes); never the auth key.
  'crawl-key-secret',
  // T-702: seals the admin console's session cookie (32+ random bytes, base64).
  'admin-session-secret',
  // T-702: JSON `{AUTH_GRANT_KEY, AUTH_CSRF_KEY, AUTH_CONTEXT_KEY, AUTH_REFRESH_PEPPER, AUTH_COUNTER_KEY,
  // WORKOS_COOKIE_PASSWORD}` for the API. Never a token signing key: that one stays in KMS (T-890).
  'api-auth-keys',
  // T-604: JSON `{CONTACT_KEYS}`, the platform contact keys (`1:<base64>,2:<base64>`).
  'contact-keys',
  // T-965 part 5: JSON `{EMPLOYER_WORKOS_API_KEY, EMPLOYER_AUTH_KEY, EMPLOYER_WORKOS_COOKIE_PASSWORD,
  // KV_KEY_SECRET}` for the employer API only. Every value but the WorkOS API key is its own, never a
  // copy of an api-auth-keys or kv-key-secret one.
  'employer-auth-keys',
  // T-965 part 5: JSON `{EMPLOYER_CLIENT_ASSERTION_KEYS}`, shared by the employer web and API only;
  // never the candidate web's client-assertion-key (neither web may speak for the other's visitors).
  'employer-client-assertion-key',
] as const;
export type AppSecretName = (typeof APP_SECRET_NAMES)[number];

export interface AppSecretsProps {
  readonly envName: string;
  readonly key: kms.IKey;
  readonly retainData: boolean;
}

/**
 * Placeholder secrets, created with a random value and KMS-encrypted. Nothing
 * secret is ever committed or passed through CDK context.
 */
export class AppSecrets extends Construct {
  public readonly secrets: Record<AppSecretName, secretsmanager.Secret>;

  constructor(scope: Construct, id: string, props: AppSecretsProps) {
    super(scope, id);
    const entries = APP_SECRET_NAMES.map(
      (name) =>
        [
          name,
          new secretsmanager.Secret(this, name, {
            secretName: `autopilot/${props.envName}/${name}`,
            description: `Autopilot ${props.envName}: ${name} (set out of band)`,
            encryptionKey: props.key,
            removalPolicy: props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
          }),
        ] as const,
    );
    this.secrets = Object.fromEntries(entries) as Record<AppSecretName, secretsmanager.Secret>;
  }
}
