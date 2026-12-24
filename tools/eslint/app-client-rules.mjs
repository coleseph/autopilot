/**
 * T-904 section 5.3: what a module of packages/app-client may not do. It must run unchanged on
 * Hermes (React Native) and Node, so it uses no platform global, imports only contracts and core,
 * and never reads the clock, chance or the default locale. eslint.config.mjs applies these to the
 * package; tools/app-client-rules/rules.test.ts lints planted source to prove each one fires.
 */
export const APP_CLIENT_GLOBALS = [
  'process',
  'Buffer',
  'global',
  'require',
  '__dirname',
  '__filename',
  'setImmediate',
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'XMLHttpRequest',
  'fetch',
  'crypto',
].map((name) => ({
  name,
  message:
    'No platform global in the shared client (it runs on Hermes too): requests go through the Transport and randomness through Transport.randomBytes.',
}));

/** Imports: contracts, core, relative paths, and vitest in tests. Everything else is refused. */
export function appClientImportPatterns(allowVitest) {
  const allowed = ['@autopilot/(?:contracts|core)(?:/|$)', '\\.{1,2}(?:/|$)'];
  if (allowVitest) allowed.push('vitest$');
  return [
    {
      regex: `^(?!(?:${allowed.join('|')})).+`,
      message:
        'The shared client may import only @autopilot/contracts, @autopilot/core and its own files (no React, Next, React Native, Expo or node:*).',
    },
  ];
}

export const APP_CLIENT_SYNTAX = [
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
    message: 'Take `now` as a parameter; the shared client never reads the clock itself.',
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: 'Take `now` as a parameter; the shared client never reads the clock itself.',
  },
  {
    selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message: 'No Math.random: take bytes from Transport.randomBytes.',
  },
  {
    selector:
      'CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/][arguments.length=0]',
    message: "Name the locale ('en-US'): Hermes and Node ship different locale data.",
  },
  {
    selector: "NewExpression[callee.object.name='Intl'][arguments.length=0]",
    message: "Name the locale ('en-US'): Hermes and Node ship different locale data.",
  },
];
