import { describe, expect, it } from 'vitest';
import {
  commitOverride,
  deploy,
  DeployError,
  ImagesSchema,
  lastGoodName,
  plan,
  type DeployInput,
  type Exec,
  type Images,
} from './deploy.ts';

const d = (c: string): string => `sha256:${c.repeat(64)}`;
const NEW: Images = {
  api: d('a'),
  workers: d('b'),
  web: d('c'),
  admin: d('d'),
  clamav: d('e'),
  runner: d('f'),
};
const OLD: Images = {
  api: d('1'),
  workers: d('2'),
  web: d('3'),
  admin: d('4'),
  clamav: d('5'),
  runner: d('6'),
};
const PRE_RUNNER: Omit<Images, 'runner'> = {
  api: OLD.api,
  workers: OLD.workers,
  web: OLD.web,
  admin: OLD.admin,
  clamav: OLD.clamav,
};
const TASK = 'arn:aws:ecs:us-east-1:111111111111:task/autopilot-dev/0123456789abcdef';

interface Script {
  lastGood?: Images | Omit<Images, 'runner'> | 'error';
  migrateExit?: number;
  servicesFail?: boolean;
  /** Exit code of the second migrate run (the one that clears the deployed commit). */
  clearExit?: number;
}

function fake(script: Script): { exec: Exec; calls: string[] } {
  const calls: string[] = [];
  let described = 0;
  const exec: Exec = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    const ok = (stdout = ''): Promise<{ code: number; stdout: string; stderr: string }> =>
      Promise.resolve({ code: 0, stdout, stderr: '' });
    if (line.includes('ssm get-parameter')) {
      if (script.lastGood === undefined)
        return Promise.resolve({
          code: 254,
          stdout: '',
          stderr: 'An error occurred (ParameterNotFound)',
        });
      if (script.lastGood === 'error')
        return Promise.resolve({ code: 255, stdout: '', stderr: 'AccessDenied' });
      return ok(
        JSON.stringify({
          images: script.lastGood,
          commit: 'abcdef1',
          at: '2026-12-22T00:00:00.000Z',
        }),
      );
    }
    if (line.includes('describe-stacks'))
      return ok(
        JSON.stringify([
          { OutputKey: 'PrivateSubnetIds', OutputValue: 'subnet-1,subnet-2' },
          { OutputKey: 'MigrateSecurityGroupId', OutputValue: 'sg-1' },
        ]),
      );
    if (line.includes('ecs run-task'))
      return ok(JSON.stringify({ tasks: [{ taskArn: TASK }], failures: [] }));
    if (line.includes('tasks-stopped')) return ok();
    if (line.includes('describe-tasks')) {
      described += 1;
      const exitCode = described > 1 ? (script.clearExit ?? 0) : (script.migrateExit ?? 0);
      return ok(JSON.stringify({ tasks: [{ containers: [{ exitCode }] }] }));
    }
    if (line.includes('get-log-events'))
      return ok(JSON.stringify({ events: [{ message: 'applied 0057_t702_login_roles' }] }));
    if (
      line.includes('cdk deploy') &&
      line.includes('services') &&
      script.servicesFail &&
      line.includes(d('a'))
    )
      return Promise.resolve({ code: 1, stdout: '', stderr: 'UPDATE_ROLLBACK_COMPLETE' });
    return ok();
  };
  return { exec, calls };
}

function input(f: ReturnType<typeof fake>, extra: Partial<DeployInput> = {}): DeployInput {
  return {
    env: 'dev',
    images: NEW,
    commit: '0123456789abcdef0123456789abcdef01234567',
    domain: 'dev.example.test',
    infraDir: 'infra',
    exec: f.exec,
    log: () => undefined,
    now: () => new Date('2026-12-23T12:00:00.000Z'),
    smokeFn: () => Promise.resolve({ ok: true, attempts: 1, checks: [] }),
    ...extra,
  };
}

const idx = (calls: string[], needle: string): number => calls.findIndex((c) => c.includes(needle));

/** Two migrate runs: the first records the commit, the second (after the last services deploy) has no override. */
function expectClearedAfterRollback(calls: string[], servicesDeploys: number): void {
  const runs = calls.flatMap((c, i) => (c.includes('ecs run-task') ? [i] : []));
  expect(runs).toHaveLength(2);
  expect(calls[runs[0] ?? -1]).toContain('DEPLOY_COMMIT_SHA');
  expect(calls[runs[1] ?? -1]).not.toContain('--overrides');
  const services = calls.flatMap((c, i) =>
    c.includes('cdk deploy Autopilot-dev-services') ? [i] : [],
  );
  expect(services).toHaveLength(servicesDeploys);
  expect(runs[1] ?? -1).toBeGreaterThan(services.at(-1) ?? Infinity);
  expect(idx(calls, 'ssm put-parameter')).toBe(-1);
}

describe('deploy', () => {
  it('T-959: passes the full commit to the migrate task, and nothing for a short one', async () => {
    const f = fake({ lastGood: OLD });
    await deploy(input(f));
    const run = f.calls.find((c) => c.includes('ecs run-task')) ?? '';
    expect(run).toContain(
      '"name":"DEPLOY_COMMIT_SHA","value":"0123456789abcdef0123456789abcdef01234567"',
    );
    expect(run).toContain('"containerOverrides":[{"name":"migrate"');
    expect(commitOverride('0123456')).toEqual([]);
    expect(commitOverride('0123456789ABCDEF0123456789abcdef01234567')).toEqual([]);
  });

  it('T-959: clears the deployed commit after the smoke rollback, with a second run and no override', async () => {
    const f = fake({ lastGood: OLD });
    await expect(
      deploy(input(f, { smokeFn: () => Promise.resolve({ ok: false, attempts: 3, checks: [] }) })),
    ).rejects.toThrow(/rolled back to abcdef1; deployed commit cleared/);
    expectClearedAfterRollback(f.calls, 2);
  });

  it('T-959: clears the deployed commit after CloudFormation rolls the services back', async () => {
    const f = fake({ lastGood: OLD, servicesFail: true });
    await expect(deploy(input(f))).rejects.toThrow(
      /rolled back by CloudFormation\); deployed commit cleared/,
    );
    expectClearedAfterRollback(f.calls, 1);
  });

  it('T-959: says so when clearing the deployed commit fails too', async () => {
    const f = fake({ lastGood: OLD, servicesFail: true, clearExit: 1 });
    await expect(deploy(input(f))).rejects.toThrow(/ALSO FAILED[\s\S]*still names 0123456/);
    expect(idx(f.calls, 'ssm put-parameter')).toBe(-1);
  });

  it('runs platform, migrate, services, smoke, then records the last good release in that order', async () => {
    const f = fake({ lastGood: OLD });
    await deploy(input(f));
    const order = [
      'ssm get-parameter',
      'cdk deploy Autopilot-dev-platform',
      'describe-stacks',
      'ecs run-task',
      'tasks-stopped',
      'get-log-events',
      'cdk deploy Autopilot-dev-services',
      'ssm put-parameter',
    ].map((n) => idx(f.calls, n));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const put = f.calls.at(-1) ?? '';
    expect(put).toContain(lastGoodName('dev'));
    expect(put).toContain(NEW.api);
    expect(put).toContain('0123456789abcdef');
  });

  it('stops before the services when the migrate task fails', async () => {
    const f = fake({ lastGood: OLD, migrateExit: 1 });
    await expect(deploy(input(f))).rejects.toThrow(/migrate: exit code 1/);
    expect(idx(f.calls, 'cdk deploy Autopilot-dev-services')).toBe(-1);
    expect(idx(f.calls, 'ssm put-parameter')).toBe(-1);
  });

  it('rolls the services back to the last good digests when smoke fails, and does not record', async () => {
    const f = fake({ lastGood: OLD });
    await expect(
      deploy(input(f, { smokeFn: () => Promise.resolve({ ok: false, attempts: 3, checks: [] }) })),
    ).rejects.toThrow(/rolled back to abcdef1/);
    const deploys = f.calls.filter((c) => c.includes('cdk deploy Autopilot-dev-services'));
    expect(deploys).toHaveLength(2);
    expect(deploys[0]).toContain(NEW.api);
    expect(deploys[1]).toContain(OLD.api);
    expect(deploys[1]).not.toContain(NEW.api);
    expect(idx(f.calls, 'ssm put-parameter')).toBe(-1);
  });

  it('CO-17: rolls back from a record written before the runner image, keeping this runner digest', async () => {
    const f = fake({ lastGood: PRE_RUNNER });
    await expect(
      deploy(input(f, { smokeFn: () => Promise.resolve({ ok: false, attempts: 3, checks: [] }) })),
    ).rejects.toThrow(/rolled back to abcdef1/);
    const back = f.calls.filter((c) => c.includes('cdk deploy Autopilot-dev-services'))[1] ?? '';
    expect(back).toContain(OLD.api);
    expect(back).toContain(NEW.runner);
  });

  it('fails clearly when smoke fails on a first deploy with nothing to roll back to', async () => {
    const f = fake({});
    await expect(
      deploy(input(f, { smokeFn: () => Promise.resolve({ ok: false, attempts: 1, checks: [] }) })),
    ).rejects.toThrow(/no last good release/);
    expect(f.calls.filter((c) => c.includes('cdk deploy Autopilot-dev-services'))).toHaveLength(1);
  });

  it('does not smoke-test or record a services deploy that CloudFormation rolled back', async () => {
    const f = fake({ lastGood: OLD, servicesFail: true });
    let smoked = false;
    await expect(
      deploy(
        input(f, {
          smokeFn: () => ((smoked = true), Promise.resolve({ ok: true, attempts: 1, checks: [] })),
        }),
      ),
    ).rejects.toThrow(DeployError);
    expect(smoked).toBe(false);
    expect(idx(f.calls, 'ssm put-parameter')).toBe(-1);
  });

  it('refuses to continue when the last good parameter cannot be read', async () => {
    const f = fake({ lastGood: 'error' });
    await expect(deploy(input(f))).rejects.toThrow(/could not read/);
    expect(f.calls.some((c) => c.includes('cdk deploy'))).toBe(false);
  });

  it('only ever passes images by digest', () => {
    expect(() => ImagesSchema.parse({ ...NEW, api: 'latest' })).toThrow();
    expect(() => ImagesSchema.parse({ ...NEW, api: 'sha256:abc' })).toThrow();
    expect(() => ImagesSchema.parse({ ...NEW, extra: d('f') })).toThrow();
  });

  it('prints a plan for a dry run that names every step', () => {
    const lines = plan('dev', 'dev.example.test');
    expect(lines.join('\n')).toMatch(
      /platform[\s\S]*run-task[\s\S]*services[\s\S]*smoke[\s\S]*last-good/,
    );
  });
});
