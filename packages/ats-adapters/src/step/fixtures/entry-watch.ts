/** Test entry: the watch script, which can only say what kind of page this is. */
import { watchPage, type StepTenant } from '@autopilot/ats-core/step';
import { fixtureSpec } from './fixture-spec.js';

(globalThis as unknown as Record<string, unknown>)['__watch'] = (pinned: StepTenant) =>
  watchPage(document, location.href, fixtureSpec, pinned);
