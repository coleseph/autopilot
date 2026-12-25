/**
 * Hand-over of an approved draft (T-930 D5). The app never sends a message: a `mailto:` link goes to
 * the phone's own mail app, and a plain-text draft is shown with a Copy button. The address and
 * body exist only in the hand-over result the screen holds in its own state; they never reach the
 * query cache, a route, a log or a trace (T-930 D11).
 */
import { isMailto, type Handoff } from '@autopilot/app-client/agents';

export interface HandoffPorts {
  /** Opens a URL in the phone's own app for it (React Native's `Linking.openURL`). */
  readonly openUrl: (url: string) => Promise<void>;
}

export type HandoffResult =
  | { readonly kind: 'opened' }
  /** The mail app could not be opened, or the link was not a plain `mailto:` link. */
  | { readonly kind: 'refused' }
  /** A plain-text draft to show with a Copy button. */
  | { readonly kind: 'text'; readonly text: string };

export const HANDOFF_COPY = {
  opened: 'Your mail app is open with this message. Send it from there if you want to.',
  refused: 'Could not open your mail app. Nothing was sent.',
  copied: 'Copied. It clears from the clipboard in two minutes.',
  copyFailed: 'Could not copy. Select the text above instead.',
} as const;

/** Acts on the hand-over the server returned. Anything but a plain `mailto:` link is refused. */
export async function handOver(handoff: Handoff, ports: HandoffPorts): Promise<HandoffResult> {
  if (handoff.channel === 'copy') return { kind: 'text', text: handoff.text };
  if (!isMailto(handoff.url)) return { kind: 'refused' };
  try {
    await ports.openUrl(handoff.url);
    return { kind: 'opened' };
  } catch {
    return { kind: 'refused' };
  }
}
