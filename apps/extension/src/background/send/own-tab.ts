/**
 * The tab an attempt runs in, as this worker holds it (T-957 D10). The plan and the files stay in
 * memory and go to that one tab's top frame, on the host the server named, and nowhere else.
 */
import { FillPlanSchema, type FillPlan } from '@autopilot/ats-core';
import type { extensionSendNext } from '@autopilot/contracts';
import type { z } from 'zod';
import { adapterForUrl, type BuildTarget } from '../../hosts.js';
import type { FileReply, FillSummary } from '../../messages.js';
import type { Accepted } from '../accept.js';

type Bundle = Extract<z.infer<typeof extensionSendNext.response>, { attempt: unknown }>['attempt'];
export type ContentInput = Extract<Accepted, { from: 'content' }>;

export interface Held {
  readonly bundle: Bundle;
  readonly plan: FillPlan;
  tabId?: number;
  /** What the page said about its fill. */
  summary?: FillSummary;
  /** Pages of the tab that have reported in, and who waits for the next one. */
  loads: number;
  onLoad?: () => void;
}

const hostOf = (url: string) => new URL(url).host.toLowerCase();

/** The bundle, if it agrees with itself and this build may open its page. */
export function hold(bundle: Bundle, target: BuildTarget): Held | null {
  const plan = FillPlanSchema.safeParse(bundle.plan);
  if (!plan.success || !plan.data.complete || plan.data.ats !== bundle.ats) return null;
  if (adapterForUrl(bundle.applyUrl, target) !== bundle.ats) return null;
  if (hostOf(bundle.applyUrl) !== bundle.targetHost.toLowerCase()) return null;
  return { bundle, plan: plan.data, loads: 0 };
}

/** Resolves once the tab has shown more than `seen` pages. */
export function loaded(h: Held, seen: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (h.loads > seen) resolve();
      else h.onLoad = check;
    };
    check();
  });
}

/** Every approved answer went in. No summary: the page never said, so it cannot be called complete. */
export const filledWhole = ({ summary: s }: Held): boolean =>
  s !== undefined && s.issues === 0 && s.needsYou === 0 && !s.challenge;

function fileOf(h: Held, fileId: string): FileReply {
  const op = h.plan.ops.find((o) => o.kind === 'attach' && o.file.fileId === fileId);
  const file = h.bundle.files.find((f) => f.ref === op?.signature);
  return file === undefined
    ? { error: 'not_allowed' }
    : { type: 'file', base64: file.contentBase64 };
}

/** Answers the content script in this tab, in place of the person's own fill (`fill.ts`). */
export function answerOwnTab(h: Held, { msg, frameId, url }: ContentInput): unknown {
  if (frameId !== 0) return { error: 'embed_refused' };
  const there = hostOf(url) === h.bundle.targetHost.toLowerCase();
  switch (msg.type) {
    case 'page.ready': {
      h.loads += 1;
      const told = h.onLoad;
      delete h.onLoad;
      told?.();
      return { fill: false };
    }
    case 'plan.request':
      return there
        ? { type: 'plan', applicationId: h.bundle.applicationId, plan: h.plan }
        : { error: 'not_ready' };
    case 'file.request':
      return there ? fileOf(h, msg.fileId) : { error: 'not_allowed' };
    case 'fill.result':
      h.summary = msg.summary;
      return { ok: true };
    default:
      // The worker asks this tab itself; the messages about a person's own submit mean nothing here.
      return { ok: true };
  }
}
