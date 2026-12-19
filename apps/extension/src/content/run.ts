/**
 * The content script, shared by every ATS (T-408 §7). It runs in the isolated world of the top
 * frame of an allowlisted ATS page, which is hostile input (TM-EXT-01):
 *
 * - It talks only to its own background. It never injects page scripts, never `eval`s and exposes
 *   nothing on `window`.
 * - It fills through `executeFillPlan` and `createDomDriver`, which type, choose and check, and may
 *   press a form's own "next step" button. Nothing here presses, focuses, dispatches or prevents a
 *   submit (AC 1). The bundle test checks the built file.
 * - It watches for the user's own submit with passive capture listeners and reports it only for
 *   trusted events.
 * - The plan lives in memory for one fill, then goes out of scope.
 */
import {
  captureDomSnapshot,
  createDomDriver,
  detectChallenges,
  executeFillPlan,
  toFillPlan,
  FillPlanSchema,
  type AtsKind,
  type BrowserDriver,
  type DomSnapshot,
  type FileHandle,
  type FillResult,
  type PageSpec,
  type UploadFile,
} from '@autopilot/ats-core';
import { z } from 'zod';
import { FileReply, MAX_FILE_BYTES, type ContentMessage, type FillSummary } from '../messages.js';
import { drawOverlay, type Mark } from './overlay.js';

/** What a content script needs from an adapter: parsing, steps and page markers. No submit. */
export interface ContentSpec extends PageSpec {
  readonly ats: AtsKind;
  submitButton(snap: DomSnapshot): string | null;
  isConfirmation(snap: DomSnapshot): boolean;
}

export interface RuntimeLike {
  readonly id: string;
  sendMessage(msg: ContentMessage): Promise<unknown>;
  readonly onMessage: {
    addListener(
      cb: (
        msg: unknown,
        sender: { readonly id?: string },
        respond: (r: unknown) => void,
      ) => boolean | undefined,
    ): void;
  };
}

export interface ContentEnv {
  readonly document: Document;
  readonly runtime: RuntimeLike;
  /** A fresh trace id per fill (crypto.randomUUID in the browser). */
  readonly traceId: () => string;
  /** Builds the driver; tests may wrap it. */
  readonly driver?: (doc: Document) => BrowserDriver;
}

const ReadyReply = z.object({ fill: z.boolean() });
const PlanReply = z.object({
  type: z.literal('plan'),
  applicationId: z.uuid(),
  plan: FillPlanSchema,
});
const Inbound = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fill.start') }),
  z.strictObject({ type: z.literal('page.info') }),
]);

export function summaryOf(result: FillResult, needsYou: number, skipped: number): FillSummary {
  const cap = (n: number) => Math.min(n, 1000);
  const issues = result.status === 'needs_you' ? 0 : result.issues.length;
  return {
    filled: cap(result.filled.length),
    needsYou: cap(needsYou + issues),
    skipped: cap(skipped),
    issues: cap(issues),
    challenge: result.status === 'needs_you',
  };
}

/** What the page shows now: a confirmation, a challenge, a form with errors, or nothing known. */
export function detectOutcome(
  spec: ContentSpec,
  snap: DomSnapshot,
): 'confirmation' | 'challenge' | 'validation_errors' | 'none' {
  if (spec.isConfirmation(snap)) return 'confirmation';
  if (detectChallenges(snap).length > 0) return 'challenge';
  if (spec.submitButton(snap) !== null && snap.controls.some((c) => c.invalid && c.visible))
    return 'validation_errors';
  return 'none';
}

/** Decodes base64 to bytes (atob is available in content scripts and in Node). */
export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function startContent(spec: ContentSpec, env: ContentEnv) {
  const { document: doc, runtime } = env;
  let filling = false;
  const observed = new WeakSet<EventTarget>();

  const send = async (msg: ContentMessage): Promise<unknown> => {
    try {
      return await runtime.sendMessage(msg);
    } catch {
      return undefined;
    }
  };

  /**
   * A resume the plan attaches, through the background (which checks the id against the plan).
   * Any refusal or size mismatch rejects, and the field is left to the user.
   */
  const loadFile = async (file: FileHandle): Promise<UploadFile> => {
    const reply = FileReply.safeParse(await send({ type: 'file.request', fileId: file.fileId }));
    if (!reply.success || !('base64' in reply.data)) throw new Error('file unavailable');
    const bytes = fromBase64(reply.data.base64);
    if (bytes.length !== file.size || bytes.length > MAX_FILE_BYTES) {
      throw new Error('file size mismatch');
    }
    return { name: file.name, mimeType: file.mimeType, bytes };
  };

  /** Records the user's own submit. Passive: never prevents, never dispatches. */
  const onUserSubmit = (e: Event) => {
    if (!e.isTrusted) return;
    void send({ type: 'submit.observed' });
  };

  const watchSubmit = () => {
    for (const form of doc.querySelectorAll('form')) {
      if (observed.has(form)) continue;
      observed.add(form);
      form.addEventListener('submit', onUserSubmit, { capture: true, passive: true });
    }
    const button = spec.submitButton(captureDomSnapshot(doc));
    const el = button === null ? null : doc.querySelector(button);
    if (el !== null && !observed.has(el)) {
      observed.add(el);
      el.addEventListener('click', onUserSubmit, { capture: true, passive: true });
    }
  };

  const fill = async (): Promise<FillSummary | null> => {
    if (filling) return null;
    filling = true;
    try {
      const reply = PlanReply.safeParse(await send({ type: 'plan.request' }));
      if (!reply.success) return null;
      const plan = toFillPlan(reply.data.plan);
      const driver = (env.driver ?? createDomDriver)(doc);
      const result = await executeFillPlan(driver, plan, spec, {
        traceId: env.traceId(),
        loadFile,
      });
      const marks: Mark[] = [
        ...result.filled.map((signature) => ({ signature, kind: 'filled' as const })),
        ...plan.needsYou.map((n) => ({ signature: n.signature, kind: 'needs_you' as const })),
        ...(result.status === 'needs_you'
          ? []
          : result.issues.map((i) => ({ signature: i.signature, kind: 'needs_you' as const }))),
      ];
      drawOverlay(doc, spec.parseForm(captureDomSnapshot(doc)), marks);
      const summary = summaryOf(result, plan.needsYou.length, plan.skipped.length);
      await send({ type: 'fill.result', summary });
      watchSubmit();
      return summary;
    } finally {
      filling = false;
    }
  };

  runtime.onMessage.addListener((raw, sender, respond) => {
    if (sender.id !== runtime.id) return undefined;
    const msg = Inbound.safeParse(raw);
    if (!msg.success) return undefined;
    if (msg.data.type === 'page.info') {
      respond({ title: doc.title.slice(0, 1000) });
      return undefined;
    }
    void fill().then(
      (s) => {
        respond({ ok: s !== null });
      },
      () => {
        respond({ ok: false });
      },
    );
    return true;
  });

  const ready = async () => {
    // A page after the user's submit reports what it shows; the background ignores it unless a
    // trusted submit was seen in this tab in the last 10 minutes.
    await send({ type: 'outcome.detected', outcome: detectOutcome(spec, captureDomSnapshot(doc)) });
    const r = ReadyReply.safeParse(await send({ type: 'page.ready', ats: spec.ats }));
    if (r.success && r.data.fill) await fill();
    else watchSubmit();
  };

  return { ready, fill };
}
