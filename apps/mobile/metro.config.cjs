/**
 * Metro config (T-908). Expo's defaults, plus one rule: the e2e-only egress guard resolves to an
 * empty module in every build that is not the e2e variant, so it is not in a release bundle at all
 * (`release-bundle.e2e.test.ts` proves it). On the web platform, which only the screenshot export uses,
 * `expo-screen-capture` resolves to a no-op stand-in (e2e/web-stubs). A change of APP_VARIANT needs a cold Metro cache
 * (`expo export --clear`); CI builds are always cold.
 */
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const isE2e = process.env.APP_VARIANT === 'e2e';
const E2E_ONLY = /(^|\/)e2e-egress(\.js)?$/;
// The fake bearer and its call exist only in the fake-API builds: the e2e variant and the screens export.
const isFakeApi = isE2e || process.env.EXPO_PUBLIC_FAKE_API === '1';
const FAKE_ONLY = /(^|\/)fake-transport(\.js)?$/;
const upstream = config.resolver.resolveRequest;
const WEB_STUBS = {
  'expo-screen-capture': require('path').join(__dirname, 'e2e/web-stubs/screen-capture.ts'),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && Object.hasOwn(WEB_STUBS, moduleName))
    return { type: 'sourceFile', filePath: WEB_STUBS[moduleName] };
  if (!isE2e && E2E_ONLY.test(moduleName)) return { type: 'empty' };
  if (!isFakeApi && FAKE_ONLY.test(moduleName)) return { type: 'empty' };
  const resolve = upstream ?? context.resolveRequest;
  // The workspace packages write imports as './x.js' for TypeScript's NodeNext; Metro looks for
  // that exact file, so a relative '.js' import is retried without the suffix (the .ts source).
  if (/^\.\.?\/.*\.js$/.test(moduleName)) {
    try {
      return resolve(context, moduleName, platform);
    } catch {
      return resolve(context, moduleName.slice(0, -3), platform);
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
