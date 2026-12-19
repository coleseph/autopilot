/** T-701 part 1c: admin boot config (value-free, staging rules) and the broker's Lambda invoke. */
import { randomBytes } from 'node:crypto';
import type { InvokeCommand } from '@aws-sdk/client-lambda';
import { ConfigError, formatConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { createLambdaInvoke } from './lambda-invoke.js';

const ADMIN_DEV_ENV: Record<string, string> = {
  ENV: 'dev',
  ADMIN_ORIGIN: 'http://localhost:8082',
  STAFF_EMAIL_DOMAIN: 'corp.test',
  WORKOS_STAFF_ORG_ID: 'org_staff',
  WORKOS_CLIENT_ID: 'client_admin',
  WORKOS_API_KEY: 'sk_example_admin',
  SESSION_SECRET: randomBytes(32).toString('base64'),
  DATABASE_URL: 'postgres://autopilot@127.0.0.1:54329/autopilot_dev',
};

const issues = (env: Record<string, string | undefined>) => {
  try {
    loadConfig(env);
    return [];
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    return err.issues;
  }
};

describe('admin boot config (T-701 AC 3)', () => {
  it('a dev environment passes without the break-glass broker', () => {
    expect(loadConfig(ADMIN_DEV_ENV).BREAKGLASS_BROKER_FUNCTION).toBeUndefined();
  });

  it('staging needs https, AUTOPILOT_ENV, the region and the broker', () => {
    const env = { ...ADMIN_DEV_ENV, ENV: 'staging' };
    expect(issues(env).map((i) => i.path)).toEqual([
      'AUTOPILOT_ENV',
      'AWS_REGION',
      'BREAKGLASS_BROKER_FUNCTION',
      'ADMIN_ORIGIN',
    ]);
    const ok = {
      ...env,
      AUTOPILOT_ENV: 'staging',
      ADMIN_ORIGIN: 'https://admin.corp.test',
      AWS_REGION: 'us-east-1',
      BREAKGLASS_BROKER_FUNCTION: 'autopilot-staging-breakglass-broker',
    };
    expect(issues(ok)).toEqual([]);
  });

  it('never prints a value', () => {
    const marker = 'value-marker-a7c3';
    const env = {
      ...ADMIN_DEV_ENV,
      HARDWARE_KEY_AAGUIDS: marker,
      FIDO_MDS_SERVERS: `http://${marker}`,
      SESSION_SECRET: marker,
    };
    let text = '';
    try {
      loadConfig(env);
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      text = `${err.message}\n${formatConfigError('autopilot-admin', err)}`;
    }
    expect(text).toContain('SESSION_SECRET is malformed');
    expect(text).not.toContain(marker);
    const later = issues({ ...ADMIN_DEV_ENV, HARDWARE_KEY_AAGUIDS: marker });
    expect(later).toEqual([{ path: 'HARDWARE_KEY_AAGUIDS', message: 'is malformed' }]);
    expect(issues({ ...ADMIN_DEV_ENV, FIDO_MDS_SERVERS: `http://${marker}` })).toEqual([
      { path: 'FIDO_MDS_SERVERS', message: 'is malformed' },
    ]);
  });
});

describe('break-glass broker Lambda invoke', () => {
  const lambda = (res: { FunctionError?: string; Payload?: Uint8Array }) => {
    const sent: InvokeCommand[] = [];
    return {
      sent,
      client: {
        send: (cmd: unknown) => {
          sent.push(cmd as InvokeCommand);
          return Promise.resolve(res);
        },
      },
    };
  };

  it('sends the JSON payload to the named function and returns the parsed body', async () => {
    const l = lambda({ Payload: new TextEncoder().encode('{"ok":true,"value":null}') });
    const invoke = createLambdaInvoke(l.client, 'broker-fn');
    expect(await invoke({ op: 'list' })).toEqual({ ok: true, value: null });
    expect(l.sent[0]?.input.FunctionName).toBe('broker-fn');
    expect(new TextDecoder().decode(l.sent[0]?.input.Payload as Uint8Array)).toBe('{"op":"list"}');
  });

  it('refuses a function error or a non-JSON body without echoing it', async () => {
    const secret = 'leaky-body-91';
    await expect(
      createLambdaInvoke(lambda({ FunctionError: 'Unhandled' }).client, 'f')({}),
    ).rejects.toThrow('break-glass broker failed');
    const bad = lambda({ Payload: new TextEncoder().encode(secret) });
    await expect(createLambdaInvoke(bad.client, 'f')({})).rejects.toThrow(/non-JSON$/);
  });
});
