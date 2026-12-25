/**
 * Babel for the app (T-911 R12): babel-preset-expo, plus one step in release builds that deletes
 * every `console.*` call, so nothing the app or a library prints reaches the device log. Lint
 * already bans console in src (no-console); this catches what lint cannot see.
 */
// Babel resolves a plugin path against this file.
const REMOVE_CONSOLE = './plugins/remove-console.js';

module.exports = function babelConfig(api) {
  const release = api.env('production');
  return {
    presets: ['babel-preset-expo'],
    plugins: release ? [REMOVE_CONSOLE] : [],
  };
};
