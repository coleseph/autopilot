/**
 * T-939 D10/D11: promotion moves a build that is already in the store; it never uploads. One
 * dispatch of mobile-promote.yml is one step. This file holds the step rules and the Play side;
 * asc.ts holds the App Store side.
 */
import {
  type Fetch,
  PlayError,
  type Release,
  commitEdit,
  getTrack,
  listBundles,
  openEdit,
  setTrack,
} from './play.ts';

export const STEPS = ['start', '5', '20', '50', 'complete', 'halt', 'resume'] as const;
export type Step = (typeof STEPS)[number];

export function parseStep(s: string): Step {
  const step = STEPS.find((x) => x === s);
  if (step === undefined)
    throw new PlayError(`unknown step ${JSON.stringify(s)}; one of ${STEPS.join(', ')}`);
  return step;
}

/** D11: the staged fractions, in order. */
const FRACTION: Partial<Record<Step, number>> = { start: 0.01, '5': 0.05, '20': 0.2, '50': 0.5 };

/**
 * The production release a step asks for, given what production holds now for this version code.
 * Refuses a step that does not follow from the current state, so a typo cannot jump to 100 % or
 * resume a release nobody halted.
 */
export function nextRelease(
  step: Step,
  versionCode: string,
  current: Release | undefined,
): Release {
  if (step === 'start') {
    if (current?.versionCodes.includes(versionCode) === true)
      throw new PlayError(`version code ${versionCode} is already in production`);
    // Play would replace a rollout in progress without a word; a halted one is replaced by its fix.
    if (current?.status === 'inProgress')
      throw new PlayError(
        `version code ${current.versionCodes.join(', ')} is still rolling out; complete or halt it first`,
      );
    return { versionCodes: [versionCode], status: 'inProgress', userFraction: 0.01 };
  }
  if (current?.versionCodes.includes(versionCode) !== true)
    throw new PlayError(
      `version code ${versionCode} is not the production release; run step start first`,
    );
  const fraction = current.userFraction ?? 0;
  if (step === 'halt') {
    if (current.status !== 'inProgress')
      throw new PlayError(`cannot halt a ${current.status} release`);
    return { ...current, status: 'halted' };
  }
  if (step === 'resume') {
    if (current.status !== 'halted')
      throw new PlayError(`cannot resume a ${current.status} release`);
    return current.userFraction === undefined
      ? { versionCodes: current.versionCodes, status: 'completed' }
      : {
          versionCodes: current.versionCodes,
          status: 'inProgress',
          userFraction: current.userFraction,
        };
  }
  if (current.status !== 'inProgress')
    throw new PlayError(`the release is ${current.status}; resume it before moving it on`);
  if (step === 'complete') return { versionCodes: current.versionCodes, status: 'completed' };
  const want = FRACTION[step] ?? 0;
  if (!(want > fraction))
    throw new PlayError(`the release is already at ${String(fraction)}; a rollout only grows`);
  return { versionCodes: current.versionCodes, status: 'inProgress', userFraction: want };
}

export interface PlayPromoteInput {
  readonly fetch: Fetch;
  readonly token: string;
  readonly packageName: string;
  readonly versionCode: number;
  /** The signed bundle's SHA-256 from the GitHub release record (D9). */
  readonly recordedSha256: string;
  readonly step: Step;
}

/** Applies one step to the production track. Checks the stored bundle against the record first. */
export async function promoteAndroid(input: PlayPromoteInput): Promise<Release> {
  if (!/^[0-9a-f]{64}$/u.test(input.recordedSha256))
    throw new PlayError('the recorded SHA-256 is malformed');
  if (!Number.isInteger(input.versionCode) || input.versionCode < 1)
    throw new PlayError('the version code is malformed');
  if (input.token === '') throw new PlayError('no Play access token');
  const ctx = input;
  const edit = await openEdit(ctx);
  const stored = (await listBundles(ctx, edit)).find((b) => b.versionCode === input.versionCode);
  if (stored === undefined)
    throw new PlayError(`Play has no bundle with version code ${String(input.versionCode)}`);
  if (stored.sha256 !== input.recordedSha256)
    throw new PlayError(
      `Play's bundle ${String(input.versionCode)} is ${stored.sha256}, but the release record says ${input.recordedSha256}`,
    );
  const vc = String(input.versionCode);
  const production = await getTrack(ctx, edit, 'production');
  const current =
    production.find((r) => r.versionCodes.includes(vc)) ??
    production.find((r) => r.status === 'inProgress' || r.status === 'halted');
  const next = nextRelease(input.step, vc, current);
  await setTrack(ctx, edit, 'production', next);
  await commitEdit(ctx, edit);
  return next;
}
