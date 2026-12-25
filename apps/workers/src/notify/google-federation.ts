/**
 * Google access tokens for FCM from the workers' AWS role, with no key file (T-934 D6, D7).
 *
 * Workload identity federation, three steps, all over HTTPS to fixed hosts:
 *   1. sign an AWS STS `GetCallerIdentity` request with the task role's credentials (SigV4) and
 *      hand it to Google as the subject token (it is never sent to AWS from here);
 *   2. `sts.googleapis.com` exchanges it for a federated token;
 *   3. `iamcredentials.googleapis.com` turns that into a short-lived access token for one service
 *      account, scoped to `firebase.messaging`.
 * The token is cached until five minutes before it expires and dropped when FCM refuses it. No
 * response body is ever put into an error: only the status and Google's short error status.
 */
import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import type { FcmAccessTokens } from './fcm.js';

export const GOOGLE_STS_HOST = 'sts.googleapis.com';
export const GOOGLE_IAM_HOST = 'iamcredentials.googleapis.com';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const EARLY_MS = 5 * 60_000;
const TIMEOUT_MS = 5000;

const AUDIENCE =
  /^\/\/iam\.googleapis\.com\/projects\/\d{1,20}\/locations\/global\/workloadIdentityPools\/[a-z][a-z0-9-]{2,30}[a-z0-9]\/providers\/[a-z][a-z0-9-]{2,30}[a-z0-9]$/;
const SERVICE_ACCOUNT =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}

/** One HTTPS request to Google. Replaceable, so CI never reaches Google. */
export interface GoogleRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
}
export type GoogleTransport = (
  request: GoogleRequest,
) => Promise<{ readonly status: number; readonly body: unknown }>;

export interface FederationConfig {
  readonly transport: GoogleTransport;
  readonly credentials: () => Promise<AwsCredentials>;
  readonly region: string;
  /** `//iam.googleapis.com/projects/<n>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. */
  readonly audience: string;
  /** The service account the federated identity impersonates. */
  readonly serviceAccount: string;
  readonly now?: () => Date;
}

export class GoogleAuthError extends Error {
  constructor(
    readonly step: 'sts' | 'iam',
    readonly status: number,
    readonly reason: string,
  ) {
    super(`Google ${step} refused the exchange: ${String(status)} ${reason}`);
    this.name = 'GoogleAuthError';
  }
}

const hex = (b: Buffer): string => b.toString('hex');
const sha256 = (s: string): string => hex(createHash('sha256').update(s).digest());
const hmac = (key: Buffer | string, data: string): Buffer =>
  createHmac('sha256', key).update(data).digest();

export interface SigV4Input {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly query: string;
  /** Extra headers to sign, lower-case names. `host` and `x-amz-date` are added here. */
  readonly headers: Readonly<Record<string, string>>;
  readonly region: string;
  readonly service: string;
  readonly credentials: AwsCredentials;
  readonly date: Date;
  readonly body?: string;
}

/** AWS Signature Version 4. Returns every header to send, `Authorization` included. */
export function signV4(input: SigV4Input): Record<string, string> {
  const amzDate = input.date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...input.headers,
    host: input.host,
    'x-amz-date': amzDate,
    ...(input.credentials.sessionToken === undefined
      ? {}
      : { 'x-amz-security-token': input.credentials.sessionToken }),
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${(headers[n] ?? '').trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [
    input.method,
    input.path,
    input.query,
    canonicalHeaders,
    signedHeaders,
    sha256(input.body ?? ''),
  ].join('\n');
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const kDate = hmac(`AWS4${input.credentials.secretAccessKey}`, day);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const signature = hex(hmac(hmac(kService, 'aws4_request'), toSign));
  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** The subject token Google verifies by replaying the signed request against AWS STS. */
export function awsSubjectToken(
  credentials: AwsCredentials,
  region: string,
  audience: string,
  date: Date,
): string {
  const host = `sts.${region}.amazonaws.com`;
  const signed = signV4({
    method: 'POST',
    host,
    path: '/',
    query: 'Action=GetCallerIdentity&Version=2011-06-15',
    headers: { 'x-goog-cloud-target-resource': audience },
    region,
    service: 'sts',
    credentials,
    date,
  });
  const headers = Object.entries(signed).map(([key, value]) => ({ key, value }));
  return encodeURIComponent(
    JSON.stringify({
      url: `https://${host}/?Action=GetCallerIdentity&Version=2011-06-15`,
      method: 'POST',
      headers,
    }),
  );
}

const StsReply = z.object({ access_token: z.string().min(1) });
const IamReply = z.object({ accessToken: z.string().min(1), expireTime: z.string() });

function errorStatus(body: unknown): string {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e === 'string') return e.replace(/[^A-Za-z0-9_ -]/g, '').slice(0, 40);
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'string' ? status.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) : 'error';
}

export function createGoogleAccessTokens(config: FederationConfig): FcmAccessTokens {
  if (!AUDIENCE.test(config.audience)) throw new Error('Google federation audience is malformed');
  if (!SERVICE_ACCOUNT.test(config.serviceAccount))
    throw new Error('Google service account is malformed');
  if (!REGION.test(config.region)) throw new Error('AWS region is malformed');
  const now = config.now ?? (() => new Date());
  let cached: { token: string; expires: number } | undefined;
  let inflight: Promise<string> | undefined;

  const post = (url: string, headers: Record<string, string>, body: string) =>
    config.transport({ url, headers, body, timeoutMs: TIMEOUT_MS });

  async function exchange(): Promise<string> {
    const at = now();
    const subject = awsSubjectToken(await config.credentials(), config.region, config.audience, at);
    const sts = await post(
      `https://${GOOGLE_STS_HOST}/v1/token`,
      { 'content-type': 'application/x-www-form-urlencoded' },
      new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        audience: config.audience,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token_type: 'urn:ietf:params:aws:token-type:aws4_request',
        subject_token: subject,
      }).toString(),
    );
    const federated = StsReply.safeParse(sts.body);
    if (sts.status !== 200 || !federated.success)
      throw new GoogleAuthError('sts', sts.status, errorStatus(sts.body));
    const iam = await post(
      `https://${GOOGLE_IAM_HOST}/v1/projects/-/serviceAccounts/${config.serviceAccount}:generateAccessToken`,
      {
        'content-type': 'application/json',
        authorization: `Bearer ${federated.data.access_token}`,
      },
      JSON.stringify({ scope: [FCM_SCOPE], lifetime: '3600s' }),
    );
    const access = IamReply.safeParse(iam.body);
    if (iam.status !== 200 || !access.success)
      throw new GoogleAuthError('iam', iam.status, errorStatus(iam.body));
    const expires = Date.parse(access.data.expireTime);
    cached = {
      token: access.data.accessToken,
      expires: Number.isNaN(expires) ? at.getTime() + 30 * 60_000 : expires,
    };
    return cached.token;
  }

  return {
    async get() {
      if (cached !== undefined && cached.expires - EARLY_MS > now().getTime()) return cached.token;
      // One exchange at a time: concurrent sends share it.
      inflight ??= exchange().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
    drop() {
      cached = undefined;
    },
  };
}

/** The production transport: fixed hosts only, no redirects, a timeout. */
export function fetchGoogleTransport(): GoogleTransport {
  return async (request) => {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || (url.host !== GOOGLE_STS_HOST && url.host !== GOOGLE_IAM_HOST))
      throw new Error('refusing a request to a host that is not a pinned Google host');
    const res = await fetch(url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    const body: unknown = await res.json().catch(() => null);
    return { status: res.status, body };
  };
}
