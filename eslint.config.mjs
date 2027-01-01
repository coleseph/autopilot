import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import autopilot from './tools/eslint/index.mjs';
import {
  APP_CLIENT_GLOBALS,
  APP_CLIENT_SYNTAX,
  appClientImportPatterns,
} from './tools/eslint/app-client-rules.mjs';
import {
  MOBILE_GUARDED_SYNTAX,
  MOBILE_SENSITIVE_SCREENS,
  MOBILE_TEXT_INPUT_PATH,
  mobileImportPatterns,
  MOBILE_NO_WEBVIEW_PATTERN,
  MOBILE_NO_WEBVIEW_SYNTAX,
} from './tools/eslint/mobile-security-rules.mjs';

const MODEL_SDKS = {
  group: ['@anthropic-ai/*', 'openai', '@aws-sdk/client-bedrock*'],
  message: 'Call models only through @autopilot/llm-gateway.',
};
const NO_APPS = { group: ['**/apps/*'], message: 'Packages must not import from apps/*.' };
// T-102: database access only through @autopilot/db (withUserTx / withSystemTx).
const RAW_DB = {
  group: [
    'pg',
    'pg-*',
    'postgres',
    'drizzle-orm/node-postgres',
    'drizzle-orm/node-postgres/*',
    '@autopilot/db/src/*',
  ],
  message:
    'Use @autopilot/db (createDataAccess, withUserTx, withSystemTx); no raw pools or clients.',
};

// T-908: the web-only stand-ins for native modules (`*.web.ts` under `web-stubs/`, used by the
// screenshot export only) are reached by Metro's platform resolution and never by path.
const WEB_STUBS = {
  group: ['**/web-stubs/**', '**/*.web', '**/*.web.ts'],
  message:
    'Web stubs are picked by Metro for the screens export; never import one by path (T-908).',
};
// T-102: tenant settings are set only by packages/db/src/tx.ts, transaction-locally.
const gucSelector = (names) =>
  `Literal[value=/app\\.(${names})/], TemplateElement[value.raw=/app\\.(${names})/]`;
const TENANT_GUC = {
  selector: gucSelector('user_id|system_scope|guest_id|employer_[a-z_]+'),
  message:
    'app.user_id / app.system_scope / app.guest_id / app.employer_* are set only by withUserTx/withSystemTx/withEmployerTx/withGuestTx in packages/db/src/tx.ts.',
};

export default defineConfig(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'docs/plan/**',
      'tools/boundaries/fixtures/**',
      'tools/ci/fixtures/**',
      '.stryker-tmp/**',
      'reports/**',
      '.semgrep/**',
      '**/*.cjs',
      // Maestro's GraalJS scripts (T-908): they run in Maestro, with its `http` global, not in Node.
      'apps/mobile/e2e/scripts/**',
      'packages/observability/src/classification.generated.ts',
      'packages/contracts/src/ai-consent.generated.ts',
      'packages/contracts/src/send-approval.generated.ts',
      '**/cdk.out/**',
      '**/.next/**',
      'apps/web/next-env.d.ts',
      'apps/employer/next-env.d.ts',
      'apps/admin/public/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { autopilot },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['warn', { max: 60, skipBlankLines: true, skipComments: true }],
      // Chokepoints (docs/plan/06 section 1): models only via packages/llm-gateway.
      'no-restricted-imports': ['error', { patterns: [MODEL_SDKS, NO_APPS, RAW_DB] }],
      'no-restricted-syntax': ['error', TENANT_GUC],
      'autopilot/no-io-in-db-tx': 'error',
      'autopilot/no-concurrent-tx-queries': 'error',
      // T-002 S1 (ASVS V1.3.2, V15.3.5): no dynamic code, strict equality, no implicit coercion.
      // `x == null` stays allowed: it tests null and undefined together and juggles no types.
      'no-eval': 'error',
      'no-new-func': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-implicit-coercion': 'error',
    },
  },
  { files: ['**/*.mjs'], extends: [tseslint.configs.disableTypeChecked] },
  {
    // T-710: a voided promise must end in .catch(...), or its rejection is unhandled.
    // Server processes only: a browser tab survives an unhandled rejection, a server does not.
    files: ['apps/api/**/*.ts', 'apps/workers/**/*.ts', 'apps/admin/**/*.ts'],
    // Tests run under vitest, which already fails the run on an unhandled rejection.
    ignores: ['**/*.test.ts', '**/test/**', '**/__tests__/**'],
    rules: { 'autopilot/no-void-promise': 'error' },
  },
  {
    files: ['packages/core/**/*.ts'],
    rules: { complexity: ['warn', 10] },
  },
  {
    files: ['packages/llm-gateway/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [NO_APPS, RAW_DB] }] },
  },
  {
    files: ['packages/db/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [MODEL_SDKS, NO_APPS] }] },
  },
  {
    files: [
      'eslint.config.mjs',
      'packages/db/src/tx.ts',
      'packages/db/src/**/*.test.ts',
      'packages/db/src/__tests__/**',
    ],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // T-904 section 5.3: the shared client runs on Hermes and Node, tests included (T-908 reruns them
    // under jest-expo). It also keeps the repo-wide tenant-setting rule.
    files: ['packages/app-client/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', ...APP_CLIENT_GLOBALS],
      'no-restricted-imports': ['error', { patterns: appClientImportPatterns(false) }],
      'no-restricted-syntax': ['error', TENANT_GUC, ...APP_CLIENT_SYNTAX],
    },
  },
  {
    files: ['packages/app-client/**/*.test.ts', 'packages/app-client/test/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: appClientImportPatterns(true) }] },
  },
  {
    // Fixture servers and tooling tests are not application code.
    files: ['fixtures/**/*.ts', 'tools/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [MODEL_SDKS] }] },
  },
  {
    // T-108: routes are registered only through defineRoute (default-deny authz declaration).
    files: ['apps/api/src/**/*.ts'],
    // The two registration functions themselves: the candidate one, and the employer one (T-965).
    ignores: ['apps/api/src/routing/defineRoute.ts', 'apps/api/src/employer/routing.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.object.name='app'][callee.property.name=/^(get|post|put|patch|delete|head|options|all|route)$/]",
          message: 'Register routes with defineRoute (apps/api/src/routing/defineRoute.ts).',
        },
        // T-965: this block replaced the base rule, so the API had lost the tenant-setting ban.
        TENANT_GUC,
        // T-866 D5: the words a model may be sent for a visitor are picked in one file.
        {
          selector: "CallExpression[callee.name='selectGuestWords']",
          message: 'selectGuestWords is called in apps/api/src/start/read.ts only (T-866 D5).',
        },
      ],
    },
  },
  {
    // T-719 section 2: no inline styles anywhere in the UI. The CSP keeps `style-src 'self'` with
    // no 'unsafe-inline', so a `style` prop would be blocked anyway; fail early instead.
    files: ['packages/ui/src/**/*.tsx', 'apps/web/src/**/*.tsx', 'apps/employer/src/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='style']",
          message: 'No inline styles (CSP). Use a data-* variant and a CSS class in packages/ui.',
        },
        {
          // TM-WEB-01: no raw HTML from any source; render text, never markup.
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'No dangerouslySetInnerHTML (TM-WEB-01). Render text.',
        },
        TENANT_GUC,
      ],
    },
  },
  {
    // Integration tests create their own throwaway database.
    files: ['packages/observability/src/**/*.int.test.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [MODEL_SDKS, NO_APPS] }] },
  },
  {
    files: ['tools/**/*.mjs'],
    languageOptions: {
      globals: { URL: 'readonly', process: 'readonly', console: 'readonly' },
    },
  },
  {
    // The service worker is plain JavaScript served as is; its link check is security-relevant (T-731).
    files: ['apps/web/public/sw.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        self: 'readonly',
        URL: 'readonly',
      },
    },
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['infra/lambda/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    // T-910: the PKCE verifier, state and proof ids come from the platform's secure random source.
    files: ['apps/mobile/src/session/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use Crypto.randomBytes (expo-crypto).' },
      ],
    },
  },
  {
    // T-911 section 5 (AC 4): storage, clipboard and the like only through src/security, and
    // nothing printed: the app's one logger is src/security/log.ts (R12).
    files: ['apps/mobile/src/**/*.ts', 'apps/mobile/src/**/*.tsx'],
    rules: {
      'no-console': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [MODEL_SDKS, NO_APPS, RAW_DB, WEB_STUBS, ...mobileImportPatterns()],
        },
      ],
      'no-restricted-syntax': ['error', TENANT_GUC, ...MOBILE_GUARDED_SYNTAX],
    },
  },
  {
    files: MOBILE_SENSITIVE_SCREENS,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [MOBILE_TEXT_INPUT_PATH],
          patterns: [MODEL_SDKS, NO_APPS, RAW_DB, WEB_STUBS, ...mobileImportPatterns()],
        },
      ],
    },
  },
  {
    // The Babel config and its console-strip plugin (T-911 R12) are CommonJS that Babel loads as is.
    files: ['apps/mobile/babel.config.js', 'apps/mobile/plugins/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'writable', require: 'readonly' },
    },
  },
  {
    // The wrappers themselves, and their tests, which stand in for the native modules.
    files: ['apps/mobile/src/security/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [MODEL_SDKS, NO_APPS, RAW_DB, WEB_STUBS, MOBILE_NO_WEBVIEW_PATTERN] },
      ],
      'no-restricted-syntax': ['error', TENANT_GUC, ...MOBILE_NO_WEBVIEW_SYNTAX],
    },
  },
  {
    files: ['**/*.test.ts'],
    rules: { 'max-lines-per-function': 'off' },
  },
  {
    // T-814: unit tests never sleep on the wall clock. Integration, system and browser tests talk to
    // real processes and keep their waits; the allow-list below only shrinks.
    // Shared helpers that unit tests import are held to the same rule (T-814 part 2), so a sleep
    // cannot move out of a test file into the helper it calls.
    files: [
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/__tests__/**/*.ts',
      '**/test/**/*.ts',
      '**/testing.ts',
      '**/testing/**/*.ts',
    ],
    ignores: [
      '**/*.int.test.ts',
      '**/*.system.test.ts',
      '**/*.e2e.test.ts',
      '**/e2e/**',
      'tools/system-test/**',
    ],
    rules: { 'autopilot/no-test-sleep': 'error' },
  },
);
