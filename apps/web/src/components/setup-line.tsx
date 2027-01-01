import type { OnboardingView } from '@autopilot/contracts';
import Link from 'next/link';
import { hasStart } from '../lib/guest-offer-api.js';
import { loadOnboarding } from '../lib/onboarding-api.js';
import { progressLine, startProgress } from '../lib/onboarding-start.js';
import { serverDeps } from '../lib/server-api.js';

/**
 * One line on Today while the start of onboarding is not done (T-853 D5): where the person stands
 * and a link; after it, the first step that is due. Never beside the keep line, which wins while the
 * start cookie is there (T-869 D2).
 */
export async function SetupLine() {
  const deps = await serverDeps();
  if (hasStart(deps)) return null;
  const res = await loadOnboarding(deps);
  if (!res.ok) return null;
  const p = startProgress(res.value);
  if (p.done) return <DueLine view={res.value} />;
  return (
    <p>
      Finish setting up: {progressLine(p).toLowerCase()}. <Link href="/onboarding">Go on</Link>
    </p>
  );
}

/** After the start: the first later step whose moment has come (T-853 D4), one line, or nothing. */
function DueLine({ view }: { view: OnboardingView }) {
  const first = (view.due ?? [])[0];
  const step = view.steps.find((s) => s.id === first);
  if (step === undefined) return null;
  return (
    <p>
      Before your first application goes: {step.label.toLowerCase()}.{' '}
      <Link href="/onboarding">Do it now</Link>
    </p>
  );
}
