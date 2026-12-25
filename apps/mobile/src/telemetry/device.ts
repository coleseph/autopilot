/**
 * The fields every T-936 event carries about the build and the phone (design section 3): the
 * platform, the OS major version, the app version and the build id. Nothing that names the phone
 * or the person.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { AppVersion, BuildId, type ClientEvent } from '@autopilot/contracts';
import { UNSTAMPED_BUILD_ID } from '../config/release';

export type DeviceFields = Pick<ClientEvent, 'platform' | 'osMajor' | 'appVersion' | 'buildId'>;

/** The release a build without a store version reports (a dev or test build). */
export const UNRELEASED_VERSION = '0.0.0';

/** The OS major version as the contract's bounded integer: iOS "17.4" is 17, Android its API level. */
export function osMajorOf(version: string | number): number {
  const n = typeof version === 'number' ? Math.trunc(version) : Number.parseInt(version, 10);
  return Number.isFinite(n) ? Math.min(40, Math.max(10, n)) : 10;
}

export function deviceFieldsOf(input: {
  readonly os: string;
  readonly osVersion: string | number;
  readonly appVersion: unknown;
  readonly buildId: unknown;
}): DeviceFields {
  const version = AppVersion.safeParse(input.appVersion);
  const build = BuildId.safeParse(input.buildId);
  return {
    platform: input.os === 'ios' ? 'ios' : 'android',
    osMajor: osMajorOf(input.osVersion),
    appVersion: version.success ? version.data : UNRELEASED_VERSION,
    buildId: build.success ? build.data : UNSTAMPED_BUILD_ID,
  };
}

/** This phone and build, read once from the bundled config. */
export function deviceFields(): DeviceFields {
  return deviceFieldsOf({
    os: Platform.OS,
    osVersion: Platform.Version,
    appVersion: Constants.expoConfig?.version,
    buildId: Constants.expoConfig?.extra?.['buildId'],
  });
}
