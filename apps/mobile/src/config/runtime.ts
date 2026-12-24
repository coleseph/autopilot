import Constants from 'expo-constants';
import { parseVariant, type Variant } from './variants';

/** The build's variant and API origin, read from the bundled app config and nowhere else. */
export interface RuntimeConfig {
  readonly variant: Variant;
  readonly apiOrigin: string;
}

export function readRuntimeConfig(extra: Record<string, unknown> | undefined): RuntimeConfig {
  const variant = parseVariant(
    typeof extra?.['variant'] === 'string' ? extra['variant'] : undefined,
  );
  const apiOrigin = extra?.['apiOrigin'];
  if (typeof apiOrigin !== 'string' || apiOrigin === '')
    throw new Error('the app was built without an API origin');
  return { variant, apiOrigin };
}

let cached: RuntimeConfig | undefined;

export function runtimeConfig(): RuntimeConfig {
  cached ??= readRuntimeConfig(Constants.expoConfig?.extra);
  return cached;
}
