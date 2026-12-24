import Link from 'next/link';
import { TURN_ON_TEXT } from '../lib/ai-consent-view.js';

/**
 * Shown in place of an AI action while AI is off (T-924 section 6): a plain line and a link to the
 * one place the choice is made, never an error. Screens read `aiAllowed` from the session.
 */
export function TurnOnAi({ what }: { what: string }) {
  return (
    <p role="status" data-testid="turn-on-ai">
      {TURN_ON_TEXT} {what}{' '}
      <Link href="/settings/privacy" className="ap-button" data-variant="secondary" data-size="sm">
        Turn on AI
      </Link>
    </p>
  );
}
