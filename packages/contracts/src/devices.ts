/** The browsers and systems a sign-in names, and the words for them (T-510). Nothing finer is kept. */
import { z } from 'zod';

export const DEVICE_BROWSERS = ['edge', 'firefox', 'chrome', 'safari', 'other'] as const;
export const DEVICE_OSES = ['windows', 'android', 'ios', 'macos', 'linux', 'other'] as const;
export const DeviceBrowserSchema = z.enum(DEVICE_BROWSERS);
export const DeviceOsSchema = z.enum(DEVICE_OSES);
export type DeviceBrowser = z.infer<typeof DeviceBrowserSchema>;
export type DeviceOs = z.infer<typeof DeviceOsSchema>;
/** Display names for the sign-in notice and audit labels ("Chrome on macOS"). */
export const DEVICE_BROWSER_NAMES: Readonly<Record<DeviceBrowser, string>> = {
  edge: 'Edge',
  firefox: 'Firefox',
  chrome: 'Chrome',
  safari: 'Safari',
  other: 'Browser',
};
export const DEVICE_OS_NAMES: Readonly<Record<DeviceOs, string>> = {
  windows: 'Windows',
  android: 'Android',
  ios: 'iOS',
  macos: 'macOS',
  linux: 'Linux',
  other: 'unknown OS',
};
