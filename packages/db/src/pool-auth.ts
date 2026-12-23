/**
 * Database authentication by IAM token (T-702 section 6). With `DB_IAM_AUTH=1` a service connects as
 * its `*_login` role with a short-lived RDS token in place of a password: the pool asks for a token
 * for each new connection, so pool churn never reuses an expired one (tokens last 15 minutes). The
 * connection uses TLS with certificate verification against the RDS CA bundle baked into the image.
 */
import { readFileSync } from 'node:fs';

export interface IamTokenRequest {
  readonly hostname: string;
  readonly port: number;
  readonly username: string;
  readonly region: string;
}

export interface IamAuth {
  readonly region: string;
  /** Override for tests; defaults to the AWS SDK's RDS signer. */
  readonly token?: (request: IamTokenRequest) => Promise<string>;
}

export interface PoolAuth {
  readonly iam: IamAuth;
  /** PEM text of the CA bundle the server certificate must chain to. */
  readonly sslCa: string;
}

export const DEFAULT_RDS_CA_FILE = '/app/certs/rds-global-bundle.pem';

export class PoolAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoolAuthError';
  }
}

/** The AWS SDK signer, loaded on first use so non-IAM processes never touch the SDK. */
export async function awsIamToken(request: IamTokenRequest): Promise<string> {
  const { Signer } = await import('@aws-sdk/rds-signer');
  return new Signer({
    region: request.region,
    hostname: request.hostname,
    port: request.port,
    username: request.username,
  }).getAuthToken();
}

/**
 * IAM settings from the environment, or undefined when `DB_IAM_AUTH` is not "1". The messages name
 * the variable only. A missing region or an unreadable CA file stops the boot: falling back to an
 * unverified connection is never an option.
 */
export function poolAuthFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): PoolAuth | undefined {
  if (env['DB_IAM_AUTH'] !== '1') return undefined;
  const region = env['AWS_REGION'];
  if (region === undefined || region === '')
    throw new PoolAuthError('AWS_REGION is required with DB_IAM_AUTH');
  const caFile = env['DB_SSL_CA_FILE'] ?? DEFAULT_RDS_CA_FILE;
  let sslCa: string;
  try {
    sslCa = readFile(caFile);
  } catch {
    throw new PoolAuthError('DB_SSL_CA_FILE is not readable');
  }
  if (!sslCa.includes('BEGIN CERTIFICATE'))
    throw new PoolAuthError('DB_SSL_CA_FILE has no certificate');
  return { iam: { region }, sslCa };
}

/** Splits a postgres URL into what the signer and the pool need; a password in it is refused. */
export function parseDbUrl(connectionString: string): {
  host: string;
  port: number;
  user: string;
  database: string;
} {
  const url = new URL(connectionString);
  if (url.password !== '')
    throw new PoolAuthError('DATABASE_URL must not carry a password with IAM auth');
  const user = decodeURIComponent(url.username);
  if (user === '') throw new PoolAuthError('DATABASE_URL needs a user with IAM auth');
  return {
    host: url.hostname,
    port: url.port === '' ? 5432 : Number(url.port),
    user,
    database: decodeURIComponent(url.pathname.replace(/^\//u, '')) || user,
  };
}

/**
 * A connection URL carrying a fresh IAM token as its password and TLS verification against the CA
 * file, for libraries that take only a URL (the DBOS migrator). The token lasts 15 minutes, so build
 * it right before use. `caFile` is the path the CA bundle was read from.
 */
export async function iamConnectionString(
  connectionString: string,
  auth: PoolAuth,
  caFile: string,
): Promise<string> {
  const { host, port, user } = parseDbUrl(connectionString);
  const token = auth.iam.token ?? awsIamToken;
  const url = new URL(connectionString);
  url.password = await token({ hostname: host, port, username: user, region: auth.iam.region });
  url.searchParams.set('sslmode', 'verify-full');
  url.searchParams.set('sslrootcert', caFile);
  return url.href;
}
