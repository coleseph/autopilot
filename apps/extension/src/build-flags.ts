/**
 * Extension build flags (T-008).
 *
 * Submit-assist (the extension helping with the final submit step) exists only
 * in prod builds. The flag is decided from the bundler-defined build target,
 * not from anything the page, storage or a runtime setting can change, so a
 * dev or staging build can never help submit to a real employer.
 */
import { readBuildTarget } from '@autopilot/ats-core';

export interface BuildFlags {
  readonly buildTarget: string;
  readonly submitAssistEnabled: boolean;
}

/** Pure: flags for a given build target. */
export function flagsFor(buildTarget: string): BuildFlags {
  return Object.freeze({ buildTarget, submitAssistEnabled: buildTarget === 'prod' });
}

export const BUILD_FLAGS: BuildFlags = flagsFor(readBuildTarget());
