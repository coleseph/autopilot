/**
 * When to ask for notification permission (T-935 D1, D2). The system prompt is shown at most once:
 * only after a moment where a notification helps, and never again after a refusal, because the
 * system will not show it again and nagging would only burn the one chance.
 */
export type OsPermission = 'undetermined' | 'granted' | 'denied';

export type AskState = 'never_asked' | 'asked';

export type PermissionPlan =
  | { readonly action: 'none' }
  | { readonly action: 'explain_then_ask' }
  | { readonly action: 'register' }
  | { readonly action: 'show_how_to_enable' };

/** `helpful` is true after the first needs-you item or approval; never true at launch. */
export function planPermission(input: {
  readonly os: OsPermission;
  readonly asked: AskState;
  readonly helpful: boolean;
}): PermissionPlan {
  if (input.os === 'granted') return { action: 'register' };
  if (input.os === 'denied') return { action: 'show_how_to_enable' };
  if (input.asked === 'asked' || !input.helpful) return { action: 'none' };
  return { action: 'explain_then_ask' };
}
