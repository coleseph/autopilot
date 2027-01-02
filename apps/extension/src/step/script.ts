/**
 * The step script (T-754 D3 to D8, section 3 step 5): injected by file into the top frame of a form
 * on a system where the person sends, on the person's press, in the isolated world. It answers two
 * messages of its own background and nothing else:
 *
 * - `step.plan`: reads its own address, checks it against the pinned tenant and job, then plans the
 *   step. It answers with our answer keys and the saved-question keys that matched, and, for the
 *   panel only, which fields are the person's. The plan stays here.
 * - `step.fill`: reads its own address again (the page can move while the server answers), fills
 *   the empty planned fields with the values it is handed, and answers with counts.
 *
 * It holds no loop, timer or observer. The one thing it leaves in the page is the listener that
 * tells the background the person pressed something (D17). It imports no zod: the built file is
 * checked by `checkStepBundle`, which refuses dynamic code.
 */
import {
  createStepDriver,
  fillStep,
  planStep,
  questionKeyOfStep,
  readStep,
  watchTrustedPress,
  type StepFamily,
  type StepPlan,
  type StepSpec,
  type StepTenant,
  type StepValue,
} from '@autopilot/ats-core/step';
import {
  isFillMessage,
  isPlanMessage,
  type FillReply,
  type PlanReply,
  type RawValue,
  type ScriptChrome,
  type ScriptSender,
} from './wire.js';

const FLAG = '__autopilotStepScript';
/** Labels shown in the panel are page text: capped, and never sent to the server. */
const MAX_YOURS = 50;
const MAX_LABEL = 200;

interface Held {
  readonly plan: Extract<StepPlan, { ok: true }>;
  readonly pinned: StepTenant;
  readonly families: ReadonlyMap<string, StepFamily>;
}

/** The value handed in, as the kind of write its field takes; null when they do not fit. */
export function stepValueOf(family: StepFamily, raw: RawValue): StepValue | null {
  if (family === 'text' || family === 'long_text')
    return typeof raw === 'string' ? { kind: 'text', text: raw } : null;
  if (family === 'checkboxes')
    return typeof raw === 'string' ? null : { kind: 'choices', chosen: [...raw] };
  if (family === 'file') return null;
  return typeof raw === 'string' ? { kind: 'choice', choice: raw } : null;
}

export interface ScriptEnv {
  readonly chrome: ScriptChrome;
  readonly document: Document;
  /** The page's own address, read anew on every call. */
  href(): string;
  readonly spec: StepSpec;
}

const fromOwnBackground = (env: ScriptEnv, sender: ScriptSender): boolean =>
  sender.id === env.chrome.runtime.id && sender.tab === undefined;

interface ScriptState {
  readonly env: ScriptEnv;
  readonly driver: ReturnType<typeof createStepDriver>;
  held: Held | null;
  listening: boolean;
}

function planNow(st: ScriptState, pinned: StepTenant, savedKeys: readonly string[]): PlanReply {
  st.held = null;
  const saved = { keys: new Set(savedKeys), keyOf: questionKeyOfStep };
  const p = planStep(st.driver, st.env.spec, { href: st.env.href(), pinned }, saved);
  if (!p.ok) return { ok: false, reason: p.reason };
  const byId = new Map(readStep(st.driver.snapshot()).map((f) => [f.id, f.family] as const));
  const families = new Map<string, StepFamily>();
  for (const a of p.asks) {
    const family = byId.get(a.fieldId);
    if (family !== undefined) families.set(a.key, family);
  }
  st.held = { plan: p, pinned, families };
  return {
    ok: true,
    // A file slot is the person's until the resume hand-off (part 4b): its key is not asked for.
    answerKeys: p.asks
      .filter((a) => !savedKeys.includes(a.key) && families.get(a.key) !== 'file')
      .map((a) => a.key),
    questionKeys: p.asks.filter((a) => savedKeys.includes(a.key)).map((a) => a.key),
    yours: p.yours.slice(0, MAX_YOURS).map((y) => ({
      label: y.label.slice(0, MAX_LABEL),
      required: y.required,
      why: y.why,
    })),
  };
}

function fillNow(st: ScriptState, values: readonly (readonly [string, RawValue])[]): FillReply {
  const h = st.held;
  st.held = null;
  if (h === null) return { status: 'no_plan' };
  const map = new Map<string, StepValue>();
  for (const [key, raw] of values) {
    const family = h.families.get(key);
    const v = family === undefined ? null : stepValueOf(family, raw);
    if (v !== null) map.set(key, v);
  }
  const at = { href: st.env.href(), pinned: h.pinned };
  const result = fillStep(st.driver, st.env.spec, at, h.plan, map);
  if (!st.listening) {
    st.listening = true;
    watchTrustedPress(st.env.document, () => {
      void st.env.chrome.runtime.sendMessage({ type: 'step.pressed' }).catch(() => undefined);
    });
  }
  return {
    status: result.status,
    counts: { ...result.counts },
    filledKeys: [...result.filledKeys],
  };
}

export function createStepScript(env: ScriptEnv): {
  onMessage(msg: unknown, sender: ScriptSender): PlanReply | FillReply | null;
} {
  const st: ScriptState = {
    env,
    driver: createStepDriver(env.document),
    held: null,
    listening: false,
  };
  return {
    onMessage(msg, sender) {
      if (!fromOwnBackground(env, sender)) return null;
      if (isPlanMessage(msg)) return planNow(st, msg.pinned, msg.savedQuestionKeys);
      if (isFillMessage(msg)) return fillNow(st, msg.values);
      return null;
    },
  };
}

/** Starts the script once per page: a second injection of the same file adds nothing. */
export function startStepScript(env: ScriptEnv): void {
  const g = globalThis as Record<string, unknown>;
  if (g[FLAG] === true) return;
  g[FLAG] = true;
  const script = createStepScript(env);
  env.chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    const reply = script.onMessage(msg, sender);
    if (reply === null) return undefined;
    respond(reply);
    return undefined;
  });
}
