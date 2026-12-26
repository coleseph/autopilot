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
  applicationsResumeArtifact,
  extensionFillSession,
  jobsSave,
  MAX_RENDERED_RESUME_BYTES,
  type ExtensionOutcome,
} from '@autopilot/contracts';
import { FillPlanSchema, type FillPlan } from '@autopilot/ats-core';
import { z } from 'zod';
import type { BuildTarget } from '../hosts.js';
import type { ContentMessage, FileReply, FillSummary } from '../messages.js';
import { EmbedReport, MAX_FILE_BYTES, PageInfoReply } from '../messages.js';
import type { AuthedApi } from './api.js';
import type { StorageArea } from './chrome.js';
import { checkEmbed, type EmbedReason } from './embed.js';
import { NotPairedError } from './tokens.js';
import { ExtensionOutdatedError } from './api.js';

/** The renderer's cap on a resume (T-704 §7), and the base64 length that encodes it. */
const MAX_INLINE_BYTES = MAX_RENDERED_RESUME_BYTES;
const MAX_INLINE_BASE64 = Math.ceil(MAX_INLINE_BYTES / 3) * 4;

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
  /** The application this page's last plan was refused for as unapproved (T-708 §11). */
  review: z.uuid().optional(),
  /** Of those, the rendered resumes the API serves inline (T-704 §8), never by URL. */
  inline: z.array(z.uuid()).max(10).optional(),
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
  readonly sendToTab: (
    tabId: number,
    msg: unknown,
    opts?: { readonly frameId: number; readonly documentId: string },
  ) => Promise<unknown>;
  /** The build target: decides whether a loopback embedder is allowed (fixtures, never prod). */
  readonly target: BuildTarget;
  readonly now: () => number;
  /** Fetch for presigned resume downloads only. */
  readonly fetch: typeof fetch;
  /** Build-time origin of presigned downloads; a URL on any other origin is refused. */
  readonly filesOrigin: string;
  /** Build-time web app origin: the only place "Review on the web" opens. */
  readonly appOrigin: string;
  /** chrome.tabs.create for the review page. */
  readonly openTab: (url: string) => Promise<void>;
  /** chrome.runtime.sendMessage to the side panel, if one is open; ids and enums only. */
  readonly notifyPanel: (msg: FillNotice) => Promise<void>;
}

/** Sent to the side panel when a plan is refused because the draft is not approved yet. */
export interface FillNotice {
  readonly type: 'fill.notice';
  readonly tabId: number;
  readonly notice: 'awaiting_review';
}

/** base64 of bytes, in chunks so a large file does not overflow the argument list. */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Per frame: the top frame keeps the plain tab key, an embedded frame adds its frame id. */
const tabKey = (tabId: number, frameId: number) =>
  frameId === 0 ? `tab:${String(tabId)}` : `tab:${String(tabId)}:${String(frameId)}`;

/**
 * What the background decided about one embedded frame's current document (T-726 §2.3). The
 * verdict is bound to `documentId`: a frame that navigates is a new document and is judged again.
 */
const FrameRecord = z.strictObject({
  documentId: z.string().max(100),
  ats: z.string().max(20),
  /** The embedding page's hostname: display and policy only, never an authorization input. */
  embedderHost: z.string().max(253).optional(),
  verdict: z.union([z.literal('ok'), z.string().max(40)]),
  /** Set by an explicit, rechecked "Fill this page"; a plan request after it is refused. */
  allowFillUntil: z.number().int().optional(),
});
type FrameRecord = z.infer<typeof FrameRecord>;
const frameKey = (tabId: number, frameId: number) => `frame:${String(tabId)}:${String(frameId)}`;
const framesKey = (tabId: number) => `frames:${String(tabId)}`;
/** How long after a successful recheck the frame may ask for its plan. */
export const FILL_ALLOW_MS = 30_000;
const MAX_FRAMES_PER_TAB = 20;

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
  /** 0 for the top frame. */
  readonly frameId?: number;
  readonly documentId?: string;
}

export interface FillTarget {
  readonly frameId: number;
  readonly ats: string;
  /** Hostname of the embedding page; absent for the top frame. */
  readonly host?: string;
}

export type FillStartReply =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason?: EmbedReason | 'failed';
      readonly choose?: readonly FillTarget[];
    };

const OUTCOME_OF: Record<'confirmation' | 'validation_errors' | 'challenge', ExtensionOutcome> = {
  confirmation: 'submitted',
  validation_errors: 'validation_errors',
  challenge: 'challenge',
};

function errorOf(err: unknown): { error: FillError; state?: string } {
  if (err instanceof NotPairedError) return { error: 'not_paired' };
  if (err instanceof ExtensionOutdatedError) return { error: 'outdated' };
  if (err instanceof ApiError && err.status === 404) return { error: 'no_application' };
  if (err instanceof ApiError && err.status === 409) {
    const state = detailOf(err, 'state');
    return state === undefined ? { error: 'not_ready' } : { error: 'not_ready', state };
  }
  return { error: 'failed' };
}

const StateCode = z.string().regex(/^[a-z_]{1,40}$/);
/** One detail of an API refusal, checked: a state name or an application id, nothing else. */
function detailOf(err: ApiError, path: 'state' | 'applicationId'): string | undefined {
  const code = err.body.error.details?.find((d) => d.path === path)?.code;
  const ok = (path === 'state' ? StateCode : z.uuid()).safeParse(code);
  return ok.success ? ok.data : undefined;
}

export function createFillController(deps: FillDeps) {
  const readTab = async (tabId: number, frameId = 0): Promise<TabState> => {
    const k = tabKey(tabId, frameId);
    const parsed = TabState.safeParse((await deps.session.get(k))[k] ?? {});
    return parsed.success ? parsed.data : {};
  };
  const writeTab = (tabId: number, frameId: number, state: TabState) =>
    deps.session.set({ [tabKey(tabId, frameId)]: TabState.parse(state) });

  /**
   * One tab record changes one message at a time. Each handler reads the record and writes it
   * back, so two at once would lose one write: a submit seen while the fill result was on its way
   * (T-814, system journey step 6). A failed step does not hold up the next. A slow step holds the
   * ones after it: a submit seen while `plan()` still waits on the API is recorded once the plan
   * is in, in order. `file.request` writes no record and stays outside the queue.
   */
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(key: string, step: () => Promise<T>): Promise<T> => {
    const run = (queues.get(key) ?? Promise.resolve()).then(step, step);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  };

  const readFrame = async (tabId: number, frameId: number): Promise<FrameRecord | null> => {
    const k = frameKey(tabId, frameId);
    const parsed = FrameRecord.safeParse((await deps.session.get(k))[k]);
    return parsed.success ? parsed.data : null;
  };
  const frameIds = async (tabId: number): Promise<number[]> => {
    const raw = (await deps.session.get(framesKey(tabId)))[framesKey(tabId)];
    const parsed = z.array(z.number().int().nonnegative()).max(MAX_FRAMES_PER_TAB).safeParse(raw);
    return parsed.success ? parsed.data : [];
  };
  const writeFrame = async (tabId: number, frameId: number, rec: FrameRecord) => {
    const ids = await frameIds(tabId);
    const next = ids.includes(frameId) ? ids : [...ids, frameId].slice(-MAX_FRAMES_PER_TAB);
    await deps.session.set({
      [frameKey(tabId, frameId)]: FrameRecord.parse(rec),
      [framesKey(tabId)]: next,
    });
  };

  const prefs = async (): Promise<Prefs> => {
    const parsed = Prefs.safeParse((await deps.local.get(PREFS_KEY))[PREFS_KEY]);
    return parsed.success ? parsed.data : DEFAULT_PREFS;
  };

  const startTop = async (tabId: number): Promise<FillStartReply> => {
    try {
      await deps.sendToTab(tabId, { type: 'fill.start' });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  };

  /** Judges an embedded frame's message: its verdict is bound to the sender's document. */
  const gateFrame = async (
    msg: ContentMessage,
    tabId: number,
    frameId: number,
    documentId: string,
  ): Promise<{ error: string } | null> => {
    if (msg.type === 'page.ready') {
      const verdict =
        msg.embed === undefined
          ? ({ ok: false, reason: 'hidden_embedder' } as const)
          : checkEmbed(msg.embed, deps.target, false);
      await writeFrame(tabId, frameId, {
        documentId,
        ats: msg.ats,
        ...(verdict.ok ? { embedderHost: verdict.embedderHost } : {}),
        verdict: verdict.ok ? 'ok' : verdict.reason,
      });
      return verdict.ok ? null : { error: 'embed_refused' };
    }
    const rec = await readFrame(tabId, frameId);
    if (rec === null || rec.verdict !== 'ok') return { error: 'embed_refused' };
    // The outcome of the user's own submit arrives from the frame's next document, before its
    // page.ready; it still only posts after a trusted submit seen in this very frame (§2.5).
    if (msg.type === 'outcome.detected') return null;
    if (rec.documentId !== documentId) return { error: 'embed_refused' };
    if (msg.type === 'plan.request' && (rec.allowFillUntil ?? 0) < deps.now()) {
      return { error: 'embed_refused' };
    }
    return null;
  };

  /** Frames the user could fill now: the top frame (if it has a page) and every accepted embed. */
  const eligible = async (tabId: number, ids: readonly number[]): Promise<FillTarget[]> => {
    const out: FillTarget[] = [];
    const top = await readTab(tabId, 0);
    if (top.url !== undefined) out.push({ frameId: 0, ats: 'top' });
    for (const id of ids) {
      const rec = await readFrame(tabId, id);
      if (rec?.verdict === 'ok' && rec.embedderHost !== undefined) {
        out.push({ frameId: id, ats: rec.ats, host: rec.embedderHost });
      }
    }
    return out;
  };

  const firstRefusal = async (
    tabId: number,
    ids: readonly number[],
  ): Promise<EmbedReason | null> => {
    for (const id of ids) {
      const rec = await readFrame(tabId, id);
      if (rec !== null && rec.verdict !== 'ok') return rec.verdict as EmbedReason;
    }
    return null;
  };

  const startFrame = async (tabId: number, frameId: number): Promise<FillStartReply> => {
    const rec = await readFrame(tabId, frameId);
    if (rec === null || rec.verdict !== 'ok') return { ok: false, reason: 'failed' };
    const to = { frameId, documentId: rec.documentId };
    let probe;
    try {
      probe = EmbedReport.safeParse(await deps.sendToTab(tabId, { type: 'embed.probe' }, to));
    } catch {
      return { ok: false, reason: 'failed' };
    }
    if (!probe.success) return { ok: false, reason: 'failed' };
    const verdict = checkEmbed(probe.data, deps.target, true);
    if (!verdict.ok) {
      // Visibility changes with scrolling; every other refusal sticks to this document.
      if (verdict.reason !== 'not_visible') {
        await writeFrame(tabId, frameId, { ...rec, verdict: verdict.reason });
      }
      return { ok: false, reason: verdict.reason };
    }
    await writeFrame(tabId, frameId, {
      ...rec,
      embedderHost: verdict.embedderHost,
      allowFillUntil: deps.now() + FILL_ALLOW_MS,
    });
    try {
      await deps.sendToTab(tabId, { type: 'fill.start' }, to);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'failed' };
    }
  };

  const plan = async (tabId: number, frameId: number, url: string): Promise<PlanReply> => {
    const embedder = frameId === 0 ? undefined : (await readFrame(tabId, frameId))?.embedderHost;
    let res;
    try {
      res = await deps.api.call(extensionFillSession, {
        body: embedder === undefined ? { url } : { url, embeddedIn: { host: embedder } },
      });
    } catch (err) {
      const refused = errorOf(err);
      const review =
        err instanceof ApiError && refused.state === 'awaiting_review'
          ? detailOf(err, 'applicationId')
          : undefined;
      if (review !== undefined) {
        // Kept on the tab so "Review on the web" opens this application, and the panel is told;
        // the panel itself never receives the id.
        const top = await readTab(tabId);
        await writeTab(tabId, 0, { ...top, review });
        await deps
          .notifyPanel({ type: 'fill.notice', tabId, notice: 'awaiting_review' })
          .catch(() => undefined);
      }
      return refused;
    }
    const parsed = FillPlanSchema.safeParse(res.plan);
    if (!parsed.success) return { error: 'failed' };
    const prev = await readTab(tabId, frameId);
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
    // A plan was given, so this page no longer waits for a review.
    delete next.review;
    delete next.inline;
    const inline = [
      ...new Set(
        parsed.data.ops.flatMap((op) =>
          op.kind === 'attach' && op.file.delivery === 'inline' ? [op.file.fileId] : [],
        ),
      ),
    ].filter((id) => files.includes(id));
    await writeTab(tabId, frameId, {
      ...next,
      ...(files.length > 0 ? { files: files.slice(0, 10) } : {}),
      ...(inline.length > 0 ? { inline: inline.slice(0, 10) } : {}),
    });
    return { type: 'plan', applicationId: res.applicationId, plan: parsed.data };
  };

  const recordFill = async (tabId: number, frameId: number, s: FillSummary) => {
    const t = await readTab(tabId, frameId);
    if (t.applicationId === undefined) return { ok: false };
    await writeTab(tabId, frameId, {
      ...t,
      summary: { filled: s.filled, needsYou: s.needsYou, issues: s.issues },
    });
    return { ok: true };
  };

  const submitSeen = async (tabId: number, frameId: number) => {
    const t = await readTab(tabId, frameId);
    if (t.applicationId === undefined) return { ok: false };
    await writeTab(tabId, frameId, { ...t, submitObservedAt: deps.now() });
    return { ok: true };
  };

  const outcome = async (
    tabId: number,
    frameId: number,
    url: string,
    detected: 'confirmation' | 'validation_errors' | 'challenge' | 'none',
  ) => {
    const t = await readTab(tabId, frameId);
    const seen = t.submitObservedAt;
    if (t.applicationId === undefined || seen === undefined) return { posted: false };
    // Only the board the submit was seen on may report it (a confirmation-looking page on another
    // allowlisted host in the same tab must not mark this application submitted).
    if (t.url === undefined || !sameHost(t.url, url)) return { posted: false };
    if (deps.now() - seen > OUTCOME_WINDOW_MS) {
      await writeTab(tabId, frameId, withoutSubmit(t));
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
    await writeTab(tabId, frameId, withoutSubmit(t));
    return { posted: true };
  };

  /**
   * A rendered resume (T-704 §8): the API sends the bytes in the response. The base64 is capped
   * before decoding, and the bytes must match the size and sha256 the API reported. They go only
   * to the content script's reply: never to storage, a log or the panel.
   */
  const inlineFile = async (applicationId: string, fileId: string): Promise<FileReply> => {
    let res;
    try {
      res = await deps.api.call(applicationsResumeArtifact, {
        params: { applicationId },
        body: { fileId },
      });
    } catch (err) {
      return { error: errorOf(err).error };
    }
    if (res.contentBase64.length > MAX_INLINE_BASE64 || res.size > MAX_INLINE_BYTES) {
      return { error: 'failed' };
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(res.contentBase64), (c) => c.charCodeAt(0));
    } catch {
      return { error: 'failed' };
    }
    if (bytes.length !== res.size || bytes.length > MAX_FILE_BYTES) return { error: 'failed' };
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== res.sha256) return { error: 'failed' };
    return { type: 'file', base64: res.contentBase64 };
  };

  const file = async (
    tabId: number,
    frameId: number,
    url: string,
    fileId: string,
  ): Promise<FileReply> => {
    const t = await readTab(tabId, frameId);
    if (t.applicationId === undefined || t.files?.includes(fileId) !== true) {
      return { error: 'not_allowed' };
    }
    if (t.url === undefined || !sameHost(t.url, url)) return { error: 'not_allowed' };
    if (t.inline?.includes(fileId) === true) return inlineFile(t.applicationId, fileId);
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

  /** The messages that read and write the tab record; `onContent` runs them one at a time. */
  const onRecord = async (
    msg: Exclude<ContentInput['msg'], { type: 'file.request' }>,
    tabId: number,
    frameId: number,
    url: string,
  ): Promise<unknown> => {
    switch (msg.type) {
      case 'page.ready': {
        const t = await readTab(tabId, frameId);
        await writeTab(tabId, frameId, { ...t, url });
        // An embedded form always waits for the user's own "Fill this page" (T-726 §2.3.5).
        return { fill: frameId === 0 && (await prefs()).autoFillOnOpen };
      }
      case 'plan.request':
        return plan(tabId, frameId, url);
      case 'fill.result':
        return recordFill(tabId, frameId, msg.summary);
      case 'submit.observed':
        return submitSeen(tabId, frameId);
      case 'outcome.detected':
        return outcome(tabId, frameId, url, msg.outcome);
    }
  };

  return {
    /** Content-script messages, already accepted by `acceptMessage`. */
    async onContent({
      msg,
      tabId,
      url,
      frameId = 0,
      documentId = '',
    }: ContentInput): Promise<unknown> {
      if (frameId !== 0) {
        const refused = await gateFrame(msg, tabId, frameId, documentId);
        if (refused !== null) return refused;
      }
      if (msg.type === 'file.request') return file(tabId, frameId, url, msg.fileId);
      return serial(tabKey(tabId, frameId), () => onRecord(msg, tabId, frameId, url));
    },

    /**
     * The panel's "Fill this page": the content script then asks for the plan itself. A tab with
     * embedded forms has one target at a time: one eligible frame is used, several are listed for
     * the user to pick, and an embedded frame is rechecked here, not only at page.ready (§2.3.4).
     */
    async fill(tabId: number, wanted?: number): Promise<FillStartReply> {
      const ids = await frameIds(tabId);
      if (ids.length === 0 && wanted === undefined) return startTop(tabId);
      const targets = await eligible(tabId, ids);
      if (wanted !== undefined) {
        if (!targets.some((t) => t.frameId === wanted)) return { ok: false, reason: 'failed' };
        return wanted === 0 ? startTop(tabId) : startFrame(tabId, wanted);
      }
      if (targets.length > 1) return { ok: false, choose: targets };
      const only = targets[0];
      if (only === undefined) {
        const reason = await firstRefusal(tabId, ids);
        return reason === null ? { ok: false } : { ok: false, reason };
      }
      return only.frameId === 0 ? startTop(tabId) : startFrame(tabId, only.frameId);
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

    /**
     * The panel's "Review on the web": opens the web review page for the application this tab's
     * plan was last refused for. The id comes from the background's own record, never the panel.
     */
    async openReview(tabId: number): Promise<{ ok: true } | { error: 'not_ready' | 'failed' }> {
      const review = (await readTab(tabId)).review;
      if (review === undefined) return { error: 'not_ready' };
      try {
        await deps.openTab(new URL(`/review/${review}`, deps.appOrigin).toString());
        return { ok: true };
      } catch {
        return { error: 'failed' };
      }
    },

    prefs,
    async setPrefs(p: Prefs): Promise<void> {
      await deps.local.set({ [PREFS_KEY]: Prefs.parse(p) });
    },
  };
}

export type FillController = ReturnType<typeof createFillController>;
