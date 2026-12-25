import { describe, expect, it } from 'vitest';
import { createPool } from './client.js';
import {
  DEFAULT_RDS_CA_FILE,
  PoolAuthError,
  iamConnectionString,
  parseDbUrl,
  poolAuthFromEnv,
  type PoolAuth,
} from './pool-auth.js';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const read = (): string => PEM;

describe('poolAuthFromEnv (T-702)', () => {
  it('is off unless DB_IAM_AUTH is exactly "1"', () => {
    expect(poolAuthFromEnv({}, read)).toBeUndefined();
    expect(poolAuthFromEnv({ DB_IAM_AUTH: '0', AWS_REGION: 'us-east-1' }, read)).toBeUndefined();
  });

  it('reads the CA bundle from the default path and carries the region', () => {
    let path = '';
    const auth = poolAuthFromEnv({ DB_IAM_AUTH: '1', AWS_REGION: 'us-east-1' }, (p) => {
      path = p;
      return PEM;
    });
    expect(path).toBe(DEFAULT_RDS_CA_FILE);
    expect(auth?.iam.region).toBe('us-east-1');
    expect(auth?.sslCa).toBe(PEM);
  });

  it('refuses a missing region, an unreadable file and a file with no certificate', () => {
    expect(() => poolAuthFromEnv({ DB_IAM_AUTH: '1' }, read)).toThrow('AWS_REGION is required');
    expect(() =>
      poolAuthFromEnv({ DB_IAM_AUTH: '1', AWS_REGION: 'us-east-1' }, () => {
        throw new Error('ENOENT /secret/path');
      }),
    ).toThrow(new PoolAuthError('DB_SSL_CA_FILE is not readable'));
    expect(() =>
      poolAuthFromEnv({ DB_IAM_AUTH: '1', AWS_REGION: 'us-east-1' }, () => 'nothing'),
    ).toThrow('DB_SSL_CA_FILE has no certificate');
  });
});

describe('parseDbUrl', () => {
  it('splits host, port, user and database', () => {
    expect(parseDbUrl('postgres://autopilot_app_login@db.example:5433/autopilot')).toEqual({
      host: 'db.example',
      port: 5433,
      user: 'autopilot_app_login',
      database: 'autopilot',
    });
  });
  it('defaults the port and refuses a password or a missing user', () => {
    expect(parseDbUrl('postgres://u@h/d').port).toBe(5432);
    expect(() => parseDbUrl('postgres://u:pw@h/d')).toThrow('must not carry a password');
    expect(() => parseDbUrl('postgres://h/d')).toThrow('needs a user');
  });
});

describe('IAM pool', () => {
  // A fresh token counter per test: shared, the token numbers depended on which test ran first
  // (T-814: the nightly shuffled run caught it with seed 516433218651).
  const iamAuth = (): { auth: PoolAuth; requests: string[] } => {
    const requests: string[] = [];
    const auth: PoolAuth = {
      iam: {
        region: 'us-east-1',
        token: (r) => {
          requests.push(`${r.username}@${r.hostname}:${String(r.port)}/${r.region}`);
          return Promise.resolve(`token-${String(requests.length)}`);
        },
      },
      sslCa: PEM,
    };
    return { auth, requests };
  };

  it('asks for a token per new connection and verifies the server certificate', async () => {
    const { auth, requests } = iamAuth();
    const pool = createPool({
      connectionString: 'postgres://autopilot_app_login@127.0.0.1:1/d',
      auth,
    });
    const opts = pool.options as {
      password?: unknown;
      ssl?: { rejectUnauthorized?: boolean; ca?: string };
    };
    expect(opts.ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
    expect(typeof opts.password).toBe('function');
    const password = opts.password as () => Promise<string>;
    expect(await password()).toBe('token-1');
    expect(await password()).toBe('token-2');
    expect(requests[0]).toBe('autopilot_app_login@127.0.0.1:1/us-east-1');
    await pool.end();
  });

  it('builds a URL with the token and verify-full for URL-only libraries', async () => {
    const { auth } = iamAuth();
    const url = new URL(await iamConnectionString('postgres://m@h:5432/d', auth, '/app/ca.pem'));
    expect(url.password).toMatch(/^token-/u);
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
    expect(url.searchParams.get('sslrootcert')).toBe('/app/ca.pem');
  });
});
