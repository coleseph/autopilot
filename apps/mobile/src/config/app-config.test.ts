import type { ExpoConfig } from 'expo/config';

/** Evaluates app.config.ts the way `expo prebuild` does, under one build environment. */
function configFor(env: Record<string, string>): ExpoConfig {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    let config: ExpoConfig | undefined;
    jest.isolateModules(() => {
      config = jest.requireActual<{ default: ExpoConfig }>('../../app.config').default;
    });
    if (config === undefined) throw new Error('app.config.ts exported nothing');
    return config;
  } finally {
    for (const k of Object.keys(process.env))
      if (!(k in saved)) Reflect.deleteProperty(process.env, k);
    Object.assign(process.env, saved);
  }
}

const PROD = {
  APP_VARIANT: 'prod',
  API_ORIGIN: 'https://api.example.test',
  WEB_ORIGIN: 'https://app.example.test',
};

describe('the store build config (T-939 D3, T-911 R9)', () => {
  it('a prod build carries the tag version and build number on both platforms', () => {
    const c = configFor({ ...PROD, APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' });
    expect(c.version).toBe('1.4.2');
    expect(c.ios?.buildNumber).toBe('1040203');
    expect(c.android?.versionCode).toBe(1_040_203);
  });

  it('a prod build without the tag values does not configure at all', () => {
    expect(() => configFor(PROD)).toThrow(/APP_VERSION and APP_BUILD_NUMBER are required/);
  });

  it('sets iOS 17.4 and Android 10 as the oldest versions, with no plain-http traffic', () => {
    const c = configFor({ ...PROD, APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' });
    expect(c.ios?.deploymentTarget).toBe('17.4');
    const props = (c.plugins ?? []).find(
      (p): p is [string, { android: Record<string, unknown> }] =>
        Array.isArray(p) && p[0] === 'expo-build-properties',
    );
    expect(props?.[1].android).toEqual({ minSdkVersion: 29, usesCleartextTraffic: false });
  });

  it('configures no over-the-air updates (MD-07)', () => {
    const c = configFor({ ...PROD, APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' });
    expect(c.updates).toBeUndefined();
    expect(JSON.stringify(c.plugins)).not.toContain('expo-updates');
  });
});

describe('T-928 the microphone declaration (D3, D5, section 3)', () => {
  it('asks only for the practice microphone, with the store text, and never records in the background', () => {
    const c = configFor({ ...PROD, APP_VERSION: '1.0.0', APP_BUILD_NUMBER: '1000001' });
    const plugin = c.plugins?.find((p) => Array.isArray(p) && p[0] === 'expo-audio');
    expect(plugin).toBeDefined();
    const options = (plugin as [string, Record<string, unknown>])[1];
    expect(options.microphonePermission).toMatch(/only when you choose to answer a practice/u);
    expect(options.microphonePermission).toMatch(/deleted within 24 hours/u);
    expect(options.enableBackgroundRecording).toBe(false);
    expect(c.ios?.infoPlist?.UIBackgroundModes).toBeUndefined();
    expect(c.android?.permissions ?? []).not.toContain('FOREGROUND_SERVICE_MICROPHONE');
  });
});
