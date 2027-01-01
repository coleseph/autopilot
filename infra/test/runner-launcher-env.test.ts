/**
 * T-759: where the Auto lane is deployed, the general workers' task definition carries the runner
 * launcher's settings, taken from the lane's own resources; where it is not, it carries none. The
 * settings start tasks only: which person's application may be sent is the T-959 switch's to say.
 */
import { AUTO_VENDORS } from '@autopilot/contracts/auto-egress';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, RUNNER_CONTEXT, SERVICES_CONTEXT } from './helpers.js';

type Env = { Name: string; Value: unknown }[];

function workerEnv(context: Record<string, string>): Map<string, unknown> {
  const services = build(context).stacks.dev.services;
  if (services === undefined) throw new Error('the services stack was not built');
  const defs = Object.values(
    Template.fromStack(services).findResources('AWS::ECS::TaskDefinition'),
  ).map(
    (r) =>
      (r as { Properties: { Family: string; ContainerDefinitions: { Environment?: Env }[] } })
        .Properties,
  );
  const workers = defs.find((d) => d.Family === 'autopilot-dev-workers');
  return new Map(
    (workers?.ContainerDefinitions[0]?.Environment ?? []).map((e) => [e.Name, e.Value]),
  );
}

describe(
  'the runner launcher settings of the general workers (T-759)',
  { timeout: 120_000 },
  () => {
    const NAMES = [
      'AUTO_RUNNER_CLUSTER',
      'AUTO_RUNNER_HANDOFF_BUCKET',
      'AUTO_RUNNER_KMS_KEY_ID',
      'AUTO_RUNNER_SECURITY_GROUP',
      'AUTO_RUNNER_SUBNETS',
      'AUTO_RUNNER_TASK_DEFINITION',
    ];
    const runner = (env: Map<string, unknown>) =>
      [...env.keys()].filter((k) => k.startsWith('AUTO_RUNNER_')).sort();

    it('with the lane deployed the workers get all six, with subnets for every hiring system', () => {
      const env = workerEnv({ ...SERVICES_CONTEXT, ...RUNNER_CONTEXT });
      expect(runner(env)).toEqual(NAMES);
      expect(env.get('AUTO_RUNNER_TASK_DEFINITION')).toBe('autopilot-dev-auto-runner');
      const subnets = JSON.stringify(env.get('AUTO_RUNNER_SUBNETS'));
      for (const vendor of AUTO_VENDORS) expect(subnets).toContain(vendor);
      // The ids come from the lane's own subnets, never typed in.
      expect(subnets).toContain('Fn::ImportValue');
    });

    it('without the lane the workers get none of them', () => {
      expect(runner(workerEnv(SERVICES_CONTEXT))).toEqual([]);
    });
  },
);
