/**
 * The content script, shared by every ATS (T-408 §7). It runs in the isolated world of the top
 * frame of an allowlisted ATS page (or an allowlisted frame embedded in another site's page, T-726), which is hostile input (TM-EXT-01):
 *
 * - It talks only to its own background. It never injects page scripts, never `eval`s and exposes
 *   nothing on `window`.
 * - It fills through `executeFillPlan` and `createDomDriver`, which type, choose and check, and may
 *   press a form's own "next step" button. Nothing here presses, focuses, dispatches or prevents a
 *   submit (AC 1). The bundle test checks the built file.
 * - A form whose only bot checks are passive (T-954) is filled, because a person presses Submit
 *   (T-889, ADR-0034). The check itself is never touched, read or waited on. Any other check, an
 *   emailed code or a login wall stops the fill, also when it appears while filling.
 * - It watches for the user's own submit with passive capture listeners and reports it only for
 *   trusted events.
 * - The plan lives in memory for one fill, then goes out of scope.
 */
import {
  captureDomSnapshot,
  createDomDriver,
  detectChallenges,
  executeFillPlan,
  stoppingChallenges,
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
import {
  FileReply,
  MAX_FILE_BYTES,
  type ContentMessage,
  type EmbedReport,
  type FillSummary,
} from '../messages.js';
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
  z.strictObject({ type: z.literal('embed.probe') }),
]);

/** How long to wait for an Intersection Observer v2 verdict before reporting none. */
const VISIBILITY_WAIT_MS = 1500;
const clampPx = (n: number) => Math.max(0, Math.min(100_000, Math.round(n)));

/**
 * Where this frame sits, from what the browser knows (T-726 §2.3). `ancestorOrigins` is filled in
 * by the browser and neither page can set it. `visible` is Intersection Observer v2: true only
 * when the form is on screen, not covered and not made transparent; when the browser has no v2 the
 * flag is left out, which the background treats as "not visible", never as "allowed".
 */
export async function reportEmbed(doc: Document, withVisibility: boolean): Promise<EmbedReport> {
  const view = doc.defaultView;
  const ancestors = view?.location.ancestorOrigins;
  const depth = ancestors?.length ?? 0;
  const top = depth > 0 ? (ancestors?.item(depth - 1) ?? null) : null;
  const base = {
    depth: Math.min(depth, 50),
    topOrigin: top === null ? null : top.slice(0, 300),
    width: clampPx(view?.innerWidth ?? 0),
    height: clampPx(view?.innerHeight ?? 0),
  };
  if (!withVisibility || view === null || !('IntersectionObserver' in view)) return base;
  const root = doc.querySelector('form') ?? doc.body;
  const visible = await new Promise<boolean | undefined>((resolve) => {
    const timer = setTimeout(() => {
      io.disconnect();
      resolve(undefined);
    }, VISIBILITY_WAIT_MS);
    const io = new view.IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1) as { isVisible?: boolean } | undefined;
        clearTimeout(timer);
        io.disconnect();
        resolve(typeof entry?.isVisible === 'boolean' ? entry.isVisible : undefined);
      },
      { threshold: [0.1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
    );
    io.observe(root);
  });
  return visible === undefined ? base : { ...base, visible };
}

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

/** The extension fills past a passive check (T-889). Sending without a press has its own switch. */
const PASSIVE_CHECKS_OPEN = true;

/**
 * What the page shows now: a confirmation, a challenge, a form with errors, or nothing known. Only
 * a check that would stop a fill counts as a challenge: a passive one asks nothing of the person.
 */
export function detectOutcome(
  spec: ContentSpec,
  snap: DomSnapshot,
): 'confirmation' | 'challenge' | 'validation_errors' | 'none' {
  if (spec.isConfirmation(snap)) return 'confirmation';
  if (stoppingChallenges(detectChallenges(snap), PASSIVE_CHECKS_OPEN).length > 0)
    return 'challenge';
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
      // The background now knows the application, so a submit the user makes while the fill is
      // still running is reported too, not only one made after it (T-814, journey step 6).
      watchSubmit();
      const plan = toFillPlan(reply.data.plan);
      const driver = (env.driver ?? createDomDriver)(doc);
      const result = await executeFillPlan(driver, plan, spec, {
        traceId: env.traceId(),
        loadFile,
        passiveChecksOpen: PASSIVE_CHECKS_OPEN,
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
    if (msg.data.type === 'embed.probe') {
      void reportEmbed(doc, true).then(respond, () => {
        respond({ error: 'failed' });
      });
      return true;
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
    const embedded = doc.defaultView !== null && doc.defaultView.parent !== doc.defaultView;
    const embed = embedded ? await reportEmbed(doc, false) : undefined;
    const r = ReadyReply.safeParse(
      await send({ type: 'page.ready', ats: spec.ats, ...(embed === undefined ? {} : { embed }) }),
    );
    if (r.success && r.data.fill) await fill();
    else watchSubmit();
  };

  return { ready, fill };
}
