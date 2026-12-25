/**
 * Metro config (T-908). Expo's defaults, plus one rule: the e2e-only egress guard resolves to an
 * empty module in every build that is not the e2e variant, so it is not in a release bundle at all
 * (`release-bundle.e2e.test.ts` proves it). A change of APP_VARIANT needs a cold Metro cache
 * (`expo export --clear`); CI builds are always cold.
 */
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const isE2e = process.env.APP_VARIANT === 'e2e';
const E2E_ONLY = /(^|\/)e2e-egress$/;
const upstream = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (!isE2e && E2E_ONLY.test(moduleName)) return { type: 'empty' };
  return (upstream ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
