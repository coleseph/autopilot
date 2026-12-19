/**
 * verify and submit (T-405). Submitting always goes through the SubmitGate (T-008): it re-checks
 * the environment, the target and the lane at submit time, and refuses when a challenge is on
 * the page. In One-tap the lane is never `auto`, so the extension never clicks submit.
 */
import { detectChallenges, type Challenge } from '../dom/challenges.js';
import type { DomSnapshot } from '../dom/snapshot.js';
import type { BrowserDriver } from '../driver/types.js';
import type { RefusalReason, SubmitGate } from '../guard/submit-gate.js';
import type { PageSpec } from './execute.js';
import { advanceToLastStep } from './execute.js';

export interface Issue {
  readonly kind: 'challenge' | 'invalid_field' | 'required_empty' | 'page_error';
  readonly signature?: string;
  readonly label?: string;
  /** Page text (an error message), trimmed; never a field value. */
  readonly detail?: string;
}

export interface SubmitSpec extends PageSpec {
  /** Selector of the visible submit button, or null. */
  submitButton(snap: DomSnapshot): string | null;
  /** True when the page shows the vendor's "application received" state. */
  isConfirmation(snap: DomSnapshot): boolean;
}

export function issuesOf(snap: DomSnapshot, spec: PageSpec): Issue[] {
  const issues: Issue[] = detectChallenges(snap).map((c) => ({
    kind: 'challenge' as const,
    detail: c.kind,
  }));
  const schema = spec.parseForm(snap);
  const bySelector = new Map(snap.controls.map((c) => [c.selector, c]));
  for (const f of schema.fields) {
    if (!f.locator?.visible) continue;
    const sels = [f.locator.selector, ...Object.values(f.locator.options ?? {})];
    const controls = sels.map((s) => bySelector.get(s)).filter((c) => c !== undefined);
    if (controls.some((c) => c.invalid))
      issues.push({ kind: 'invalid_field', signature: f.signature, label: f.label });
    else if (f.required && controls.length > 0 && controls.every((c) => c.empty))
      issues.push({ kind: 'required_empty', signature: f.signature, label: f.label });
  }
  for (const a of snap.alerts) issues.push({ kind: 'page_error', detail: a.slice(0, 200) });
  return issues;
}

export async function verifyPage(driver: BrowserDriver, spec: PageSpec): Promise<Issue[]> {
  return issuesOf(await driver.snapshot(), spec);
}

export interface SubmitRequestInput {
  readonly applicationId: string;
  readonly traceId: string;
}

export type SubmitResult =
  | {
      readonly status: 'submitted';
      readonly mode: 'live' | 'fixture';
      readonly policyVersion: string;
    }
  | { readonly status: 'refused'; readonly reason: RefusalReason; readonly detail: string }
  | {
      readonly status: 'needs_you';
      readonly reason: 'challenge';
      readonly challenges: readonly Challenge[];
      readonly afterSubmit: boolean;
    }
  | { readonly status: 'not_ready'; readonly issues: readonly Issue[] }
  | { readonly status: 'rejected'; readonly issues: readonly Issue[] };

export async function submitForm(
  driver: BrowserDriver,
  gate: SubmitGate,
  spec: SubmitSpec,
  req: SubmitRequestInput,
): Promise<SubmitResult> {
  const snap = await advanceToLastStep(driver, spec);
  const challenges = detectChallenges(snap);
  // The gate sees every attempt, including ones with a challenge, so the refusal is logged.
  const decision = await gate.check({
    applicationId: req.applicationId,
    traceId: req.traceId,
    targetUrl: snap.url,
    challengePresent: challenges.length > 0,
  });
  if (challenges.length > 0)
    return { status: 'needs_you', reason: 'challenge', challenges, afterSubmit: false };
  if (!decision.allowed)
    return { status: 'refused', reason: decision.reason, detail: decision.detail };
  const blocking = issuesOf(snap, spec).filter((i) => i.kind !== 'page_error');
  if (blocking.length) return { status: 'not_ready', issues: blocking };
  const button = spec.submitButton(snap);
  if (button === null)
    return { status: 'not_ready', issues: [{ kind: 'page_error', detail: 'no submit button' }] };
  await driver.click(button);
  const after = await driver.snapshot();
  const afterChallenges = detectChallenges(after);
  if (afterChallenges.length)
    return {
      status: 'needs_you',
      reason: 'challenge',
      challenges: afterChallenges,
      afterSubmit: true,
    };
  if (spec.isConfirmation(after))
    return { status: 'submitted', mode: decision.mode, policyVersion: decision.policyVersion };
  return { status: 'rejected', issues: issuesOf(after, spec) };
}
