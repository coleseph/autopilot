/**
 * Fill, outcome and save-job handling in the background (T-408 part 3b, §6, §7, §9).
 *
 * - The page URL always comes from `sender.url` (the accepted message), never from a message body,
 *   and it is re-sent to the API at every plan request, so the plan is for the page the tab shows
 *   now (§13.4).
 * - Plans are handed to the content script in the reply and never stored anywhere.
 * - `chrome.storage.session` holds, per tab, ids and counts only: the application id, the page URL
 *   (an ATS posting URL), the last fill's counts and when the user's own submit was seen (S2).
 * - An outcome is posted only after a trusted submit seen in that tab within 10 minutes.
 * - A resume is fetched only for a file id the tab's current plan attaches, from a URL on the
 *   build-time files origin, without cookies or redirects, capped at 10 MiB and checked against the
 *   size the API reported (§18). The bytes go back to the content script in the reply only.
 */
import {
  ApiError,
  applicationsFile,
  applicationsOutcome,
  extensionFillSession,
  jobsSave,
  type ExtensionOutcome,
} from '@autopilot/contracts';
import { FillPlanSchema, type FillPlan } from '@autopilot/ats-core';
import { z } from 'zod';
import type { ContentMessage, FileReply, FillSummary } from '../messages.js';
import { MAX_FILE_BYTES, PageInfoReply } from '../messages.js';
import type { AuthedApi } from './api.js';
import type { StorageArea } from './chrome.js';
import { NotPairedError } from './tokens.js';
import { ExtensionOutdatedError } from './api.js';

/** How long after a seen submit the next page may report the outcome. */
export const OUTCOME_WINDOW_MS = 10 * 60 * 1000;

const TabState = z.strictObject({
  applicationId: z.uuid().optional(),
  url: z.string().max(2048).optional(),
  summary: z
    .strictObject({
      filled: z.number().int(),
      needsYou: z.number().int(),
      issues: z.number().int(),
    })
    .optional(),
  submitObservedAt: z.number().int().optional(),
  /** File ids the current plan attaches: the only files this tab may ask for. */
  files: z.array(z.uuid()).max(10).optional(),
});
type TabState = z.infer<typeof TabState>;

const PREFS_KEY = 'prefs';
export const Prefs = z.strictObject({ autoFillOnOpen: z.boolean() });
export type Prefs = z.infer<typeof Prefs>;
export const DEFAULT_PREFS: Prefs = { autoFillOnOpen: false };

export type FillError = 'not_paired' | 'outdated' | 'no_application' | 'not_ready' | 'failed';

export type PlanReply =
  | { readonly type: 'plan'; readonly applicationId: string; readonly plan: FillPlan }
  | { readonly error: FillError; readonly state?: string };

export interface FillDeps {
  readonly api: AuthedApi;
  readonly session: StorageArea;
  readonly local: StorageArea;
  /** chrome.tabs.sendMessage: asks the tab's content script, which answers with untrusted data. */
  readonly sendToTab: (tabId: number, msg: unknown) => Promise<unknown>;
  readonly now: () => number;
  /** Fetch for presigned resume downloads only. */
  readonly fetch: typeof fetch;
  /** Build-time origin of presigned downloads; a URL on any other origin is refused. */
  readonly filesOrigin: string;
}

/** base64 of bytes, in chunks so a large file does not overflow the argument list. */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const tabKey = (tabId: number) => `tab:${String(tabId)}`;

function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

function withoutSubmit(t: TabState): TabState {
  const rest = { ...t };
  delete rest.submitObservedAt;
  return rest;
}

/** Content message accepted by `acceptMessage`: tab and URL are the sender's. */
export interface ContentInput {
  readonly msg: ContentMessage;
  readonly tabId: number;
  readonly url: string;
}

const OUTCOME_OF: Record<'confirmation' | 'validation_errors' | 'challenge', ExtensionOutcome> = {
  confirmation: 'submitted',
  validation_errors: 'validation_errors',
  challenge: 'challenge',
};

function errorOf(err: unknown): { error: FillError; state?: string } {
  if (err instanceof NotPairedError) return { error: 'not_paired' };
  if (err instanceof ExtensionOutdatedError) return { error: 'outdated' };
  if (err instanceof ApiError && err.status === 404) return { error: 'no_application' };
  if (err instanceof ApiError && err.status === 409) return { error: 'not_ready' };
  return { error: 'failed' };
}

export function createFillController(deps: FillDeps) {
  const readTab = async (tabId: number): Promise<TabState> => {
    const raw = (await deps.session.get(tabKey(tabId)))[tabKey(tabId)];
    const parsed = TabState.safeParse(raw ?? {});
    return parsed.success ? parsed.data : {};
  };
  const writeTab = (tabId: number, state: TabState) =>
    deps.session.set({ [tabKey(tabId)]: TabState.parse(state) });

  const prefs = async (): Promise<Prefs> => {
    const parsed = Prefs.safeParse((await deps.local.get(PREFS_KEY))[PREFS_KEY]);
    return parsed.success ? parsed.data : DEFAULT_PREFS;
  };

  const plan = async (tabId: number, url: string): Promise<PlanReply> => {
    let res;
    try {
      res = await deps.api.call(extensionFillSession, { body: { url } });
    } catch (err) {
      return errorOf(err);
    }
    const parsed = FillPlanSchema.safeParse(res.plan);
    if (!parsed.success) return { error: 'failed' };
    const prev = await readTab(tabId);
    const files = [
      ...new Set(parsed.data.ops.flatMap((op) => (op.kind === 'attach' ? [op.file.fileId] : []))),
    ].filter((id) => z.uuid().safeParse(id).success);
    // A new plan for another application starts a fresh tab record; either way the files allowed
    // are exactly the ones this plan attaches.
    const next: TabState =
      prev.applicationId === res.applicationId
        ? { ...prev, url }
        : { applicationId: res.applicationId, url };
    delete next.files;
    await writeTab(tabId, files.length > 0 ? { ...next, files: files.slice(0, 10) } : next);
    return { type: 'plan', applicationId: res.applicationId, plan: parsed.data };
  };

  const recordFill = async (tabId: number, s: FillSummary) => {
    const t = await readTab(tabId);
    if (t.applicationId === undefined) return { ok: false };
    await writeTab(tabId, {
      ...t,
      summary: { filled: s.filled, needsYou: s.needsYou, issues: s.issues },
    });
    return { ok: true };
  };

  const submitSeen = async (tabId: number) => {
    const t = await readTab(tabId);
    if (t.applicationId === undefined) return { ok: false };
    await writeTab(tabId, { ...t, submitObservedAt: deps.now() });
    return { ok: true };
  };

  const outcome = async (
    tabId: number,
    url: string,
    detected: 'confirmation' | 'validation_errors' | 'challenge' | 'none',
  ) => {
    const t = await readTab(tabId);
    const seen = t.submitObservedAt;
    if (t.applicationId === undefined || seen === undefined) return { posted: false };
    // Only the board the submit was seen on may report it (a confirmation-looking page on another
    // allowlisted host in the same tab must not mark this application submitted).
    if (t.url === undefined || !sameHost(t.url, url)) return { posted: false };
    if (deps.now() - seen > OUTCOME_WINDOW_MS) {
      await writeTab(tabId, withoutSubmit(t));
      return { posted: false };
    }
    if (detected === 'none') return { posted: false };
    const s = t.summary ?? { filled: 0, needsYou: 0, issues: 0 };
    try {
      await deps.api.call(applicationsOutcome, {
        params: { applicationId: t.applicationId },
        body: { outcome: OUTCOME_OF[detected], ...s },
      });
    } catch (err) {
      return { posted: false, ...errorOf(err) };
    }
    // One seen submit reports once; a validation error waits for the user's next submit.
    await writeTab(tabId, withoutSubmit(t));
    return { posted: true };
  };

  const file = async (tabId: number, url: string, fileId: string): Promise<FileReply> => {
    const t = await readTab(tabId);
    if (t.applicationId === undefined || t.files?.includes(fileId) !== true) {
      return { error: 'not_allowed' };
    }
    if (t.url === undefined || !sameHost(t.url, url)) return { error: 'not_allowed' };
    let res;
    try {
      res = await deps.api.call(applicationsFile, {
        params: { applicationId: t.applicationId },
        body: { fileId },
      });
    } catch (err) {
      return { error: errorOf(err).error };
    }
    let target: URL;
    try {
      target = new URL(res.url);
    } catch {
      return { error: 'failed' };
    }
    if (target.origin !== deps.filesOrigin || res.size > MAX_FILE_BYTES) return { error: 'failed' };
    try {
      const resp = await deps.fetch(target.href, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      if (!resp.ok) return { error: 'failed' };
      const declared = Number(resp.headers.get('content-length') ?? '0');
      if (declared > MAX_FILE_BYTES) return { error: 'failed' };
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.length > MAX_FILE_BYTES || bytes.length !== res.size) return { error: 'failed' };
      return { type: 'file', base64: toBase64(bytes) };
    } catch {
      return { error: 'failed' };
    }
  };

  return {
    /** Content-script messages, already accepted by `acceptMessage`. */
    async onContent({ msg, tabId, url }: ContentInput): Promise<unknown> {
      switch (msg.type) {
        case 'page.ready': {
          const t = await readTab(tabId);
          await writeTab(tabId, { ...t, url });
          return { fill: (await prefs()).autoFillOnOpen };
        }
        case 'plan.request':
          return plan(tabId, url);
        case 'fill.result':
          return recordFill(tabId, msg.summary);
        case 'submit.observed':
          return submitSeen(tabId);
        case 'outcome.detected':
          return outcome(tabId, url, msg.outcome);
        case 'file.request':
          return file(tabId, url, msg.fileId);
      }
    },

    /** The panel's "Fill this page": the content script then asks for the plan itself. */
    async fill(tabId: number): Promise<{ ok: boolean }> {
      try {
        await deps.sendToTab(tabId, { type: 'fill.start' });
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },

    /** Saves the posting open in the tab: URL from the content script's sender, title asked. */
    async saveJob(tabId: number): Promise<{ saved: boolean; error?: FillError }> {
      const t = await readTab(tabId);
      if (t.url === undefined) return { saved: false, error: 'no_application' };
      let title = 'Saved job';
      try {
        const info = PageInfoReply.safeParse(await deps.sendToTab(tabId, { type: 'page.info' }));
        if (info.success && info.data.title.trim() !== '') title = info.data.title.trim();
      } catch {
        // Keep the default title: the page is untrusted and may not answer.
      }
      try {
        await deps.api.call(jobsSave, { body: { url: t.url, title: title.slice(0, 300) } });
        return { saved: true };
      } catch (err) {
        return { saved: false, error: errorOf(err).error };
      }
    },

    prefs,
    async setPrefs(p: Prefs): Promise<void> {
      await deps.local.set({ [PREFS_KEY]: Prefs.parse(p) });
    },
  };
}

export type FillController = ReturnType<typeof createFillController>;
