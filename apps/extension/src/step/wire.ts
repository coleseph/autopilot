/**
 * The messages between the background and the step and watch scripts (T-754 part 4). The scripts
 * check these by hand: zod holds dynamic code, which the built-bundle check refuses. The background
 * parses every reply with its own strict schemas (`background/step-fill/wire.ts`).
 */
import type { StepTenant } from '@autopilot/ats-core/step';

export type RawValue = string | readonly string[];

export interface ScriptSender {
  readonly id?: string;
  readonly tab?: object;
}

/** The slice of the Chrome API a page script uses: its own runtime, nothing else. */
export interface ScriptChrome {
  readonly runtime: {
    readonly id: string;
    sendMessage(msg: { readonly type: 'step.pressed' }): Promise<unknown>;
    readonly onMessage: {
      addListener(
        cb: (msg: unknown, sender: ScriptSender, respond: (r: unknown) => void) => undefined,
      ): void;
    };
  };
}

export interface PlanMessage {
  readonly type: 'step.plan';
  readonly pinned: StepTenant;
  readonly savedQuestionKeys: readonly string[];
}

export interface FillMessage {
  readonly type: 'step.fill';
  readonly values: readonly (readonly [string, RawValue])[];
}

export interface WatchMessage {
  readonly type: 'watch.ask';
  readonly pinned: StepTenant;
}

export type PlanReply =
  | { readonly ok: false; readonly reason: string }
  | {
      readonly ok: true;
      readonly answerKeys: readonly string[];
      readonly questionKeys: readonly string[];
      readonly yours: readonly { label: string; required: boolean; why: string }[];
    };

export type FillReply =
  | { readonly status: 'no_plan' }
  | {
      readonly status: string;
      readonly counts: { filled: number; hadSomething: number; yours: number; never: number };
      readonly filledKeys: readonly string[];
    };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isTexts = (v: unknown, n: number, max: number): v is string[] =>
  Array.isArray(v) && v.length <= n && v.every((x) => isText(x, max));

export function isTenant(v: unknown): v is StepTenant {
  return (
    isObject(v) &&
    isText(v['tenant'], 100) &&
    v['tenant'] !== '' &&
    (v['job'] === null || isText(v['job'], 200))
  );
}

export function isPlanMessage(v: unknown): v is PlanMessage {
  return (
    isObject(v) &&
    v['type'] === 'step.plan' &&
    isTenant(v['pinned']) &&
    isTexts(v['savedQuestionKeys'], 2000, 300)
  );
}

const isValue = (v: unknown): v is RawValue => isText(v, 10_000) || isTexts(v, 100, 1000);

export function isFillMessage(v: unknown): v is FillMessage {
  return (
    isObject(v) &&
    v['type'] === 'step.fill' &&
    Array.isArray(v['values']) &&
    v['values'].length <= 600 &&
    v['values'].every(
      (e: unknown) => Array.isArray(e) && e.length === 2 && isText(e[0], 300) && isValue(e[1]),
    )
  );
}

export function isWatchMessage(v: unknown): v is WatchMessage {
  return isObject(v) && v['type'] === 'watch.ask' && isTenant(v['pinned']);
}
