/**
 * What the Settings screen needs to know about push on this phone (T-935 part 3). `PushRoot` owns
 * the flow and writes the plan here; the screen only reads it and asks for a fresh read. A fresh
 * read never prompts: the flow's `sync(false)` shows no system prompt (D2).
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { PermissionPlan } from './permission';

export interface PushStatusSource {
  /** Null where push is not set up (a build without it, or before the first read). */
  readonly plan: () => PermissionPlan | null;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads the permission again, for example after the person comes back from system settings. */
  readonly refresh: () => Promise<void>;
  /** Opens this app's page in the phone's system settings. */
  readonly openSettings: () => Promise<void>;
}

interface Actions {
  readonly refresh: () => Promise<void>;
  readonly openSettings: () => Promise<void>;
}

export interface PushStatusStore extends PushStatusSource {
  readonly setPlan: (plan: PermissionPlan | null) => void;
  readonly bind: (actions: Actions | null) => void;
}

export function createPushStatus(): PushStatusStore {
  let plan: PermissionPlan | null = null;
  let actions: Actions | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  return {
    plan: () => plan,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh: () => actions?.refresh() ?? Promise.resolve(),
    openSettings: () => actions?.openSettings() ?? Promise.resolve(),
    setPlan(next) {
      plan = next;
      emit();
    },
    bind(next) {
      actions = next;
      if (next === null) {
        plan = null;
        emit();
      }
    },
  };
}

/** The one the app uses; a test gives its own through the context. */
export const pushStatus = createPushStatus();

export const PushStatusContext = createContext<PushStatusSource>(pushStatus);

export function usePushStatus(): { plan: PermissionPlan | null; source: PushStatusSource } {
  const source = useContext(PushStatusContext);
  const plan = useSyncExternalStore(source.subscribe, source.plan, source.plan);
  return { plan, source };
}
