import type { FailureReason } from '@autopilot/app-client';
import { OFFLINE_WRITE, type WriteState } from '../data';
import { Text } from '../ui';

/** What a write that did not go through says: offline, or the closed failure text (T-912 D7). */
export function WriteNotice({
  state,
  text,
}: {
  readonly state: WriteState;
  readonly text: Readonly<Record<FailureReason, string>>;
}) {
  if (state.status === 'blocked') return <Text accessibilityRole="alert">{OFFLINE_WRITE}</Text>;
  if (state.status === 'failed') return <Text accessibilityRole="alert">{text[state.reason]}</Text>;
  return null;
}
