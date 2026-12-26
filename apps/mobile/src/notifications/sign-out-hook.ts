/**
 * Work that must happen before the session ends, while the bearer token still works (T-935 D3:
 * the phone's push token is removed on sign-out). A hook that fails or runs long never holds
 * sign-out up: it is dropped after `HOOK_LIMIT_MS`.
 */
export const HOOK_LIMIT_MS = 3_000;

type Hook = () => Promise<unknown>;
const hooks = new Set<Hook>();

export function beforeSignOut(hook: Hook): () => void {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

export async function runBeforeSignOut(limitMs = HOOK_LIMIT_MS): Promise<void> {
  if (hooks.size === 0) return;
  const all = Promise.allSettled([...hooks].map((h) => h().catch(() => undefined)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  await Promise.race([all, limit]);
  clearTimeout(timer);
}
