/**
 * The slice of the Chrome extension API the background uses, typed here instead of pulling in
 * global chrome types. Tests pass fakes; `main.ts` (part 3) passes `globalThis.chrome`.
 * There is deliberately no `onMessageExternal` in this interface (S1).
 */
export interface MessageSender {
  readonly id?: string;
  readonly url?: string;
  readonly frameId?: number;
  /** Chrome 106+: identifies one document in a frame, so a navigated frame is a new target. */
  readonly documentId?: string;
  readonly tab?: { readonly id?: number; readonly url?: string };
}

export interface StorageArea {
  get(keys: string | readonly string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | readonly string[]): Promise<void>;
}

export interface SessionStorageArea extends StorageArea {
  setAccessLevel(opts: {
    accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
  }): Promise<void>;
}

export interface ChromeApi {
  readonly runtime: {
    readonly id: string;
    getURL(path: string): string;
    getManifest(): { readonly version: string };
    /** To the extension's own pages (the side panel); content scripts never receive it. */
    sendMessage(msg: unknown): Promise<unknown>;
    readonly onMessage: {
      addListener(
        cb: (
          msg: unknown,
          sender: MessageSender,
          respond: (r: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  };
  readonly storage: { readonly session: SessionStorageArea; readonly local: StorageArea };
  readonly identity: {
    launchWebAuthFlow(opts: { url: string; interactive: boolean }): Promise<string | undefined>;
  };
  /** None of these needs the `tabs` permission. */
  readonly tabs: {
    create(opts: {
      readonly url: string;
      readonly active: boolean;
      readonly windowId?: number;
    }): Promise<{ readonly id?: number }>;
    remove(tabId: number): Promise<void>;
    group(opts: { readonly tabIds: number }): Promise<number>;
    sendMessage(
      tabId: number,
      msg: unknown,
      opts?: { readonly frameId?: number; readonly documentId?: string },
    ): Promise<unknown>;
  };
  /** Names the group of the tab a send runs in (T-957 D10). */
  readonly tabGroups: {
    update(groupId: number, opts: { readonly title: string }): Promise<unknown>;
  };
  readonly windows: {
    /** Rejects when no window of these types is open. */
    getLastFocused(opts: {
      readonly windowTypes: readonly ['normal'];
    }): Promise<{ readonly id?: number }>;
  };
  readonly alarms: {
    get(name: string): Promise<unknown>;
    create(name: string, opts: { readonly periodInMinutes: number }): Promise<void>;
    readonly onAlarm: { addListener(cb: (alarm: { readonly name: string }) => void): void };
  };
  readonly sidePanel?: {
    setPanelBehavior(opts: { openPanelOnActionClick: boolean }): Promise<void>;
  };
}
