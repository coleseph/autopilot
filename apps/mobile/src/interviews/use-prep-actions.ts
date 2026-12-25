import { useState } from 'react';
import {
  PREP_ERROR,
  PREP_NOTICE,
  editStory,
  hideStory,
  regeneratePrepPack,
  type StoryEditBody,
} from '@autopilot/app-client/interviews';
import type { Outcome } from '@autopilot/app-client';
import type { PrepPack } from '@autopilot/contracts';
import { useWrite, type Write } from '../data';

export type PrepAction =
  | { readonly kind: 'rebuild'; readonly stage: PrepPack['stage'] }
  | { readonly kind: 'edit'; readonly storyId: string; readonly body: StoryEditBody }
  | { readonly kind: 'hide'; readonly storyId: string };

export interface PrepActions {
  readonly write: Write<PrepAction, string>;
  readonly message: { readonly ok: boolean; readonly text: string } | null;
  /** Resolves true when the server accepted the action (the edit sheet closes on it). */
  readonly run: (action: PrepAction) => Promise<boolean>;
}

const text = (table: Readonly<Record<string, string>>, key: string): string =>
  (Object.hasOwn(table, key) ? table[key] : PREP_ERROR.unavailable) ?? '';

/**
 * Rebuild, edit and hide on one write, so only one runs at a time and none is repeated. A rebuild
 * that hits the daily limit or has no application is an answer, not a failure, and says so in
 * web's words. After an accepted action the pack is read again.
 */
export function usePrepActions(itemId: string, reload: () => void): PrepActions {
  const [message, setMessage] = useState<PrepActions['message']>(null);
  const write = useWrite<PrepAction, string>(async (call, a): Promise<Outcome<string>> => {
    if (a.kind === 'rebuild') return regeneratePrepPack(call, itemId, a.stage);
    if (a.kind === 'edit') {
      const out = await editStory(call, a.storyId, a.body);
      return out.ok ? { ok: true, value: 'saved' } : out;
    }
    const out = await hideStory(call, a.storyId);
    return out.ok ? { ok: true, value: 'hidden' } : out;
  });
  const run = async (action: PrepAction): Promise<boolean> => {
    setMessage(null);
    const out = await write.run(action);
    if (out === undefined) return false;
    if (!out.ok) {
      setMessage({ ok: false, text: text(PREP_ERROR, out.reason) });
      return false;
    }
    if (out.value === 'limited' || out.value === 'needs_link') {
      setMessage({ ok: false, text: text(PREP_ERROR, out.value) });
      return false;
    }
    setMessage({
      ok: true,
      text: text(PREP_NOTICE, out.value === 'building' ? 'rebuilding' : out.value),
    });
    reload();
    return true;
  };
  return { write, message, run };
}
