/** Test entry: what a step script does on one press, with the values handed in by the test. */
import {
  createStepDriver,
  fillStep,
  planStep,
  watchTrustedPress,
  type StepResult,
  type StepTenant,
  type StepValue,
} from '@autopilot/ats-core/step';
import { fixtureSpec } from './fixture-spec.js';

interface Press {
  readonly pinned: StepTenant;
  readonly values: readonly (readonly [string, StepValue])[];
}

let presses = 0;
let watching = false;

function onPress(input: Press): { asked: string[]; result: StepResult | string } {
  const driver = createStepDriver(document);
  const plan = planStep(
    driver.snapshot(),
    fixtureSpec,
    { href: location.href, pinned: input.pinned },
    { keys: new Set(), keyOf: () => '' },
  );
  if (!plan.ok) return { asked: [], result: plan.reason };
  if (!watching) {
    watching = true;
    watchTrustedPress(document, () => {
      presses += 1;
    });
  }
  const result = fillStep(driver, fixtureSpec, plan, new Map(input.values));
  return { asked: plan.asks.map((a) => a.key), result };
}

(globalThis as unknown as Record<string, unknown>)['__step'] = {
  press: onPress,
  trustedPresses: () => presses,
};
