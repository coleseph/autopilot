/**
 * What a built step or watch script runs (T-754 part 4). `scripts/build.ts` makes one file per
 * system from this and that system's step spec, so a script holds one system's rules and nothing of
 * the send-capable content scripts.
 */
import type { StepSpec } from '@autopilot/ats-core/step';
import { startStepScript } from './script.js';
import { startWatchScript } from './watch-script.js';
import type { ScriptChrome } from './wire.js';

declare const chrome: ScriptChrome;

export function runStep(spec: StepSpec): void {
  startStepScript({ chrome, document, href: () => location.href, spec });
}

export function runWatch(spec: StepSpec): void {
  startWatchScript({ chrome, document, href: () => location.href, spec });
}
