import type { AiConsentView } from '@autopilot/contracts';
import { Button } from '@autopilot/ui';
import { answerConsentAction } from '../app/(app)/ai-consent-actions.js';

/** What may be sent, to whom, what never is, and what stops without it. Generated from the register. */
export function Disclosure({ view }: { view: AiConsentView }) {
  const d = view.disclosure;
  return (
    <div>
      <h3>Who receives it</h3>
      <ul>
        {d.providers.map((p) => (
          <li key={p.name}>
            <strong>{p.name}</strong>: {p.does} Region: {p.region}. {p.training}
          </li>
        ))}
      </ul>
      <h3>What may be sent</h3>
      <ul>
        {d.sent.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <h3>What is never sent</h3>
      <ul>
        {d.neverSent.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <h3>What stops without AI</h3>
      <ul>
        {d.without.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p>{d.retention}</p>
    </div>
  );
}

/**
 * Allow AI and Not now, side by side with the same weight and nothing pre-selected (design D5). The
 * form carries the version the person read, so a newer disclosure is refused rather than assumed.
 */
export function ConsentChoice({
  view,
  returnTo,
  allowLabel = 'Allow AI',
  declineLabel = 'Not now',
}: {
  view: AiConsentView;
  returnTo: string;
  allowLabel?: string;
  declineLabel?: string;
}) {
  return (
    <form action={answerConsentAction}>
      <input type="hidden" name="version" value={view.version} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <Button type="submit" name="answer" value="granted" variant="secondary">
        {allowLabel}
      </Button>{' '}
      <Button type="submit" name="answer" value="declined" variant="secondary">
        {declineLabel}
      </Button>
    </form>
  );
}
