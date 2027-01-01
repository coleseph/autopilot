/**
 * The slice of the Chrome API that filling a step on a system where the person sends uses (T-754
 * part 4, D13). It exists only in a build that ships a step script: there the manifest has the
 * `scripting` permission and the systems' optional hosts. Elsewhere `stepChromeOf` is null and none
 * of this runs.
 */
import type { MessageSender, StorageArea } from '../chrome.js';

export interface InjectionTarget {
  readonly tabId: number;
  readonly frameIds: readonly number[];
}

export interface StepChromeApi {
  readonly runtime: {
    readonly id: string;
    getURL(path: string): string;
    sendMessage(msg: unknown): Promise<unknown>;
  };
  readonly storage: { readonly session: StorageArea };
  readonly scripting: {
    /** Files only, from the closed list this build ships; never a function or a string of code. */
    executeScript(opts: {
      readonly target: InjectionTarget;
      readonly files: readonly string[];
      readonly world: 'ISOLATED';
    }): Promise<unknown>;
  };
  readonly permissions: {
    contains(p: { readonly origins: readonly string[] }): Promise<boolean>;
    readonly onRemoved: {
      addListener(cb: (p: { readonly origins?: readonly string[] }) => void): void;
    };
  };
  readonly tabs: {
    /** `url` is set only where the extension may see the page: a granted host, or activeTab. */
    get(tabId: number): Promise<{ readonly id?: number; readonly url?: string }>;
    sendMessage(tabId: number, msg: unknown, opts: { readonly frameId: number }): Promise<unknown>;
    readonly onUpdated: {
      addListener(cb: (tabId: number, change: { readonly status?: string }) => void): void;
    };
    readonly onRemoved: { addListener(cb: (tabId: number) => void): void };
  };
}

/** The step slice of the browser's `chrome`, or null in a build without `scripting`. */
export function stepChromeOf(chrome: unknown): StepChromeApi | null {
  const c = chrome as Partial<StepChromeApi> | undefined;
  return c?.scripting === undefined || c.permissions === undefined ? null : (c as StepChromeApi);
}

export type { MessageSender };
