/**
 * External deletion hooks (docs/design/T-210.md section 3.2). Each hook removes the user from one
 * third party (WorkOS, Google OAuth grant, Stripe customer, push endpoints). Hooks are registered
 * by the feature that owns the integration (T-103, T-504, T-508, T-509); a hook must be idempotent
 * and treat "already gone" as success.
 */
export interface ExternalDeletionHook {
  /** Stable name recorded in the deletion proof. */
  readonly name: string;
  run(userId: string): Promise<void>;
}

export class HookRegistry {
  private readonly hooks = new Map<string, ExternalDeletionHook>();

  register(hook: ExternalDeletionHook): void {
    if (!/^[a-z][a-z0-9_.-]{1,40}$/.test(hook.name))
      throw new Error(`invalid hook name ${hook.name}`);
    if (this.hooks.has(hook.name))
      throw new Error(`deletion hook ${hook.name} is already registered`);
    this.hooks.set(hook.name, hook);
  }

  /** Registration order is run order. */
  list(): readonly ExternalDeletionHook[] {
    return [...this.hooks.values()];
  }
}
