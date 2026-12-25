/**
 * Metro config (T-908). Expo's defaults, plus one rule: the e2e-only egress guard resolves to an
 * empty module in every build that is not the e2e variant, so it is not in a release bundle at all
 * (`release-bundle.e2e.test.ts` proves it). A change of APP_VARIANT needs a cold Metro cache
 * (`expo export --clear`); CI builds are always cold.
 *
 * T-918: workspace packages are TypeScript sources written for NodeNext, so a relative import says
 * `./api.js` while the file on disk is `api.ts`. Metro does not map one to the other, so a relative
 * `.js` import from a `.ts`/`.tsx` file is tried as `.ts` first and falls back to the name as
 * written. `pnpm export:check` bundles the app in CI, and src/config/metro.test.ts pins the rule.
 */
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const isE2e = process.env.APP_VARIANT === 'e2e';
const E2E_ONLY = /(^|\/)e2e-egress$/;
const upstream = config.resolver.resolveRequest;
const TS_SOURCE = /\.tsx?$/;
const RELATIVE_JS = /^\.{1,2}\/.*\.js$/;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (!isE2e && E2E_ONLY.test(moduleName)) return { type: 'empty' };
  const resolve = upstream ?? context.resolveRequest;
  if (RELATIVE_JS.test(moduleName) && TS_SOURCE.test(context.originModulePath)) {
    try {
      return resolve(context, moduleName.slice(0, -'.js'.length), platform);
    } catch {
      // Not a TypeScript sibling: resolve the name as written.
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
