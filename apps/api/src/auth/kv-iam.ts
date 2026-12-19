/**
 * IAM auth tokens for ElastiCache Serverless for Valkey (T-709 part 2, ADR-0027). A token is a
 * SigV4-presigned `connect` request for the cache and the IAM-enabled user, valid 15 minutes, used
 * as the AUTH password. A connection authenticated with one lasts 12 hours unless AUTH is sent
 * again, so `createValkeyKvWithIam` re-authenticates every 10 minutes and reconnects with a fresh
 * token. Credentials come from the task role (no static secret).
 */
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { Hash } from '@smithy/hash-node';
import { SignatureV4 } from '@smithy/signature-v4';
import type { AwsCredentialIdentityProvider } from '@smithy/types';

/** Token lifetime ElastiCache accepts. */
export const IAM_TOKEN_TTL_S = 900;

export interface IamTokenConfig {
  /** The serverless cache name (ElastiCache lowercases it). */
  readonly cacheName: string;
  /** The IAM-enabled user; its user id and user name are the same. */
  readonly userId: string;
  readonly region: string;
  readonly credentials?: AwsCredentialIdentityProvider;
  readonly now?: () => Date;
}

const rfc3986 = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** Returns a function that mints a fresh token on each call. */
export function iamTokenProvider(cfg: IamTokenConfig): () => Promise<string> {
  const host = cfg.cacheName.toLowerCase();
  const signer = new SignatureV4({
    service: 'elasticache',
    region: cfg.region,
    credentials: cfg.credentials ?? defaultProvider(),
    sha256: Hash.bind(null, 'sha256'),
    uriEscapePath: true,
  });
  return async () => {
    const signed = await signer.presign(
      {
        method: 'GET',
        protocol: 'http:',
        hostname: host,
        path: '/',
        query: { Action: 'connect', User: cfg.userId, ResourceType: 'ServerlessCache' },
        headers: { host },
      },
      { expiresIn: IAM_TOKEN_TTL_S, ...(cfg.now ? { signingDate: cfg.now() } : {}) },
    );
    const query = Object.entries(signed.query ?? {})
      .flatMap(([k, v]) =>
        (Array.isArray(v) ? v : [v]).map((x) => `${rfc3986(k)}=${rfc3986(String(x))}`),
      )
      .join('&');
    return `${host}/?${query}`;
  };
}
