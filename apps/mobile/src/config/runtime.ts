import Constants from 'expo-constants';
import { parseVariant, type Variant } from './variants';

/** The build's variant and origins, read from the bundled app config and nowhere else. */
export interface RuntimeConfig {
  readonly variant: Variant;
  readonly apiOrigin: string;
  readonly webOrigin: string;
}

export function readRuntimeConfig(extra: Record<string, unknown> | undefined): RuntimeConfig {
  const variant = parseVariant(
    typeof extra?.['variant'] === 'string' ? extra['variant'] : undefined,
  );
  const apiOrigin = extra?.['apiOrigin'];
  if (typeof apiOrigin !== 'string' || apiOrigin === '')
    throw new Error('the app was built without an API origin');
  const webOrigin = extra?.['webOrigin'];
  if (typeof webOrigin !== 'string' || webOrigin === '')
    throw new Error('the app was built without a web origin');
  // Fail closed on a misbaked release build: only dev may talk plain http (T-910 review).
  if (variant !== 'dev')
    for (const [what, origin] of [
      ['API', apiOrigin],
      ['web', webOrigin],
    ] as const)
      if (!origin.startsWith('https://'))
        throw new Error(`the ${variant} build has a ${what} origin that is not https`);
  return { variant, apiOrigin, webOrigin };
}

let cached: RuntimeConfig | undefined;

export function runtimeConfig(): RuntimeConfig {
  cached ??= readRuntimeConfig(Constants.expoConfig?.extra);
  return cached;
}
