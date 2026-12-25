/**
 * The app's only way to copy (T-911 R7). The user chose to copy; the copy is marked sensitive,
 * kept off other devices and gone after CLIP_SECONDS. iOS removes it itself (`expiresAt`, with
 * `localOnly` so Universal Clipboard never sees it). Android has no expiry, so the app clears the
 * clip when the time is up, and only if it still holds our value: it compares a SHA-256 of what is
 * there with the hash it kept, never the value itself, so the user's own later copy is left alone.
 * Android lets only the focused app read the clipboard, so a clear that falls due in the
 * background waits for the next return to the foreground.
 */
import * as Clipboard from 'expo-clipboard';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { AppState, Platform } from 'react-native';

export const CLIP_SECONDS = 120;

export interface ClipboardDeps {
  readonly os: 'ios' | 'android' | 'other';
  setString(text: string, options: Clipboard.SetStringOptions): Promise<boolean>;
  getString(): Promise<string>;
  hash(text: string): Promise<string>;
  now(): number;
  isForeground(): boolean;
  setTimer(ms: number, fire: () => void): () => void;
}

export interface SensitiveClipboard {
  /** Copies a value the user asked to copy. Resolves false when the platform refused it. */
  copy(value: string): Promise<boolean>;
  /** Called when the app comes back to the foreground, to finish a clear that fell due outside it. */
  onForeground(): Promise<void>;
}

export function createSensitiveClipboard(deps: ClipboardDeps): SensitiveClipboard {
  let ours: { hash: string; dueAt: number } | null = null;
  let cancelTimer: (() => void) | null = null;

  async function clearIfOurs(): Promise<void> {
    const held = ours;
    if (held === null || deps.now() < held.dueAt) return;
    // Outside the foreground the read would fail or return nothing: keep the clear pending.
    if (!deps.isForeground()) return;
    ours = null;
    let current: string;
    try {
      current = await deps.getString();
    } catch {
      return;
    }
    if (current !== '' && (await deps.hash(current)) === held.hash) await deps.setString('', {});
  }

  return {
    async copy(value) {
      cancelTimer?.();
      cancelTimer = null;
      const dueAt = deps.now() + CLIP_SECONDS * 1000;
      const ok = await deps.setString(value, {
        android: { isSensitive: true },
        ios: { localOnly: true, expiresAt: new Date(dueAt) },
      });
      if (!ok) return false;
      // iOS expires the item itself and asks the user before any read, so only Android clears.
      if (deps.os === 'android') {
        ours = { hash: await deps.hash(value), dueAt };
        cancelTimer = deps.setTimer(CLIP_SECONDS * 1000, () => void clearIfOurs().catch(() => {}));
      }
      return true;
    },
    onForeground: clearIfOurs,
  };
}

function platformOs(): ClipboardDeps['os'] {
  return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'other';
}

let shared: SensitiveClipboard | null = null;

/** The app's one clipboard, with its foreground hook attached. */
export function sensitiveClipboard(): SensitiveClipboard {
  if (shared !== null) return shared;
  const clip = createSensitiveClipboard({
    os: platformOs(),
    setString: (text, options) => Clipboard.setStringAsync(text, options),
    getString: () => Clipboard.getStringAsync(),
    hash: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text),
    now: () => Date.now(),
    isForeground: () => AppState.currentState === 'active',
    setTimer: (ms, fire) => {
      const t = setTimeout(fire, ms);
      return () => {
        clearTimeout(t);
      };
    },
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void clip.onForeground().catch(() => {});
  });
  shared = clip;
  return clip;
}
