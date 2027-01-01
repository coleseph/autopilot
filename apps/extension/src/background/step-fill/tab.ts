/**
 * The background's reach into a tab for filling a step (T-754 D12, D13). Every injection, of
 * either script, is preceded here by a `permissions.contains` for the page's own host: the manifest
 * has `activeTab`, and with `scripting` a press on the toolbar button would otherwise allow an
 * injection without the site's permission (Security's change 2). Files come only from the closed
 * list this build ships, into the top frame, in the isolated world.
 */
import { NotPairedError } from '../tokens.js';
import { ExtensionOutdatedError } from '../api.js';
import type { StepChromeApi } from './chrome.js';
import type { z } from 'zod';

export interface TabDeps {
  readonly chrome: StepChromeApi;
  /** The scripts this build ships (`stepScriptsFor`): nothing else is ever injected. */
  readonly scripts: readonly string[];
}

/**
 * The tab's address as the browser reports it, never as a page or message says, without its
 * fragment. Null if hidden.
 */
export async function pageUrl(deps: TabDeps, tabId: number): Promise<string | null> {
  try {
    const raw = (await deps.chrome.tabs.get(tabId)).url;
    if (raw === undefined) return null;
    // What follows `#` can hold a token of the site: it never leaves (Security, part 4 point 5).
    const u = new URL(raw);
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/** The permission pattern of exactly this page's host. */
export function exactOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

/** Whether the person granted this page's host. Any error is no. */
export async function hasSitePermission(deps: TabDeps, url: string): Promise<boolean> {
  const origin = exactOrigin(url);
  if (origin === null) return false;
  try {
    return await deps.chrome.permissions.contains({ origins: [origin] });
  } catch {
    return false;
  }
}

export type InjectOutcome = 'injected' | 'no_permission' | 'failed';

/**
 * Injects one of this build's scripts into the tab's top frame, after checking the site's
 * permission for the address the tab holds now.
 */
export async function inject(
  deps: TabDeps,
  tabId: number,
  kind: 'step' | 'watch',
  script: string,
): Promise<InjectOutcome> {
  if (!deps.scripts.includes(script)) return 'failed';
  const url = await pageUrl(deps, tabId);
  if (url === null || !(await hasSitePermission(deps, url))) return 'no_permission';
  try {
    await deps.chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: [`${kind}/${script}.js`],
      world: 'ISOLATED',
    });
    return 'injected';
  } catch {
    return 'failed';
  }
}

/** Asks the top frame's script one thing; an answer that does not parse is no answer. */
export async function askScript<S extends z.ZodType>(
  deps: TabDeps,
  tabId: number,
  msg: object,
  schema: S,
): Promise<z.infer<S> | null> {
  try {
    const reply = await deps.chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
    const parsed = schema.safeParse(reply);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type ApiFailure = 'not_paired' | 'outdated' | 'failed';

export function apiFailure(err: unknown): ApiFailure {
  if (err instanceof NotPairedError) return 'not_paired';
  if (err instanceof ExtensionOutdatedError) return 'outdated';
  return 'failed';
}
