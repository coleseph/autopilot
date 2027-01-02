import Link from 'next/link';
import { hasStart } from '../lib/guest-offer-api.js';
import { loadOnboarding } from '../lib/onboarding-api.js';
import { progressLine, startProgress } from '../lib/onboarding-start.js';
import { serverDeps } from '../lib/server-api.js';

/**
 * One line on Today while the start of onboarding is not done (T-853 D5): where the person stands
 * and a link. Never beside the keep line, which wins while the start cookie is there (T-869 D2).
 */
export async function SetupLine() {
  const deps = await serverDeps();
  if (hasStart(deps)) return null;
  const res = await loadOnboarding(deps);
  if (!res.ok) return null;
  const p = startProgress(res.value);
  if (p.done) return null;
  return (
    <p>
      Finish setting up: {progressLine(p).toLowerCase()}. <Link href="/onboarding">Go on</Link>
    </p>
  );
}
