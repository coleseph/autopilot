import type { FailureReason } from '@autopilot/app-client';
import { OFFLINE_WRITE, UNKNOWN_OUTCOME, type WriteState } from '../data';
import { Text } from '../ui';

/**
 * What a write that did not go through says: offline, "we did not hear back, it may have gone through"
 * after a call with no response, or the closed failure text (T-912 D7).
 */
export function WriteNotice({
  state,
  text,
}: {
  readonly state: WriteState;
  readonly text: Readonly<Record<FailureReason, string>>;
}) {
  if (state.status === 'blocked') return <Text accessibilityRole="alert">{OFFLINE_WRITE}</Text>;
  if (state.status === 'failed')
    return (
      <Text accessibilityRole="alert">
        {state.unknownOutcome ? UNKNOWN_OUTCOME : text[state.reason]}
      </Text>
    );
  return null;
}
