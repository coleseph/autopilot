/** Boundary rules from docs/plan/04_ARCHITECTURE.md section 2. Paths are unanchored so the self-test fixtures exercise the same rules. */
const PKG = '(^|/)packages/';

// T-819: one rule per app and package from tools/boundaries/layout.json (also the source of the
// table in doc 04 section 2): a unit may import only the workspace packages it lists.
const layout = require('./tools/boundaries/layout.json');
const layoutRules = Object.entries(layout).map(([unit, { mayImport }]) => ({
  name: `allowed-imports-${unit.replace('/', '-')}`,
  comment: `${unit} may import only: ${mayImport.join(', ') || 'no workspace package'} (tools/boundaries/layout.json).`,
  severity: 'error',
  from: { path: `(^|/)${unit}/` },
  to: {
    path: PKG,
    pathNot: [`(^|/)${unit}/`, ...mayImport.map((p) => `${PKG}${p}/`)],
  },
}));

module.exports = {
  forbidden: [
    ...layoutRules,
    {
      name: 'employer-app-imports-only-employer-contracts',
      comment:
        'apps/employer imports packages/contracts only through its employer entry (T-965 D11), so no candidate contract, schema or route reaches the employer bundle.',
      severity: 'error',
      from: { path: '(^|/)apps/employer/' },
      to: { path: `${PKG}contracts/`, pathNot: `${PKG}contracts/src/employer\\.ts$` },
    },
    {
      name: 'employer-api-imports-only-employer-surfaces',
      comment:
        'Employer handlers in apps/api (src/employer, server-employer.ts) may import only each other and the shared HTTP plumbing listed here, never a candidate handler or service (T-965 D11).',
      severity: 'error',
      from: { path: '(^|/)apps/api/src/(employer/|server-employer)' },
      to: {
        path: '(^|/)apps/api/src/',
        pathNot: [
          '(^|/)apps/api/src/(employer/|server-employer)',
          '(^|/)apps/api/src/auth/(cookies|workos|types|fake-provider|subkeys)\\.ts$',
          '(^|/)apps/api/src/plugins/(error-handler|request-id)\\.ts$',
          '(^|/)apps/api/src/routing/(rate-limit-store|defineRoute|client)\\.ts$',
        ],
      },
    },
    {
      name: 'no-package-imports-apps',
      comment: 'Packages never import from apps/*.',
      severity: 'error',
      from: { path: `${PKG}` },
      to: { path: '(^|/)apps/' },
    },
    {
      name: 'core-depends-only-on-contracts',
      comment: 'packages/core is pure: it may import only packages/contracts (and itself).',
      severity: 'error',
      from: { path: `${PKG}core/` },
      to: {
        path: `${PKG}`,
        pathNot: [`${PKG}core/`, `${PKG}contracts/`],
      },
    },
    {
      name: 'kv-depends-only-on-contracts',
      comment:
        'packages/kv (T-709 store, moved in T-714) holds auth state for the API and crawl budgets for workers: it may import only packages/contracts, never db, crypto or llm-gateway.',
      severity: 'error',
      from: { path: `${PKG}kv/` },
      to: {
        path: `${PKG}`,
        pathNot: [`${PKG}kv/`, `${PKG}contracts/`],
      },
    },
    {
      name: 'documents-depends-only-on-contracts-and-core',
      comment:
        'packages/documents (T-704 part 2) renders the resume deterministically: it may import only packages/contracts and packages/core, never db, crypto, llm-gateway or any I/O package.',
      severity: 'error',
      from: { path: `${PKG}documents/` },
      to: {
        path: `${PKG}`,
        pathNot: [`${PKG}documents/`, `${PKG}contracts/`, `${PKG}core/`],
      },
    },
    {
      name: 'app-client-depends-only-on-contracts-and-core',
      comment:
        'packages/app-client (T-904) is the platform-neutral client shared by web and mobile: it may import only packages/contracts and packages/core, never db, crypto, llm-gateway or any server package.',
      severity: 'error',
      from: { path: `${PKG}app-client/` },
      to: {
        path: `${PKG}`,
        pathNot: [`${PKG}app-client/`, `${PKG}contracts/`, `${PKG}core/`],
      },
    },
    {
      name: 'only-clients-import-app-client',
      comment:
        'Only the web and mobile apps may import packages/app-client (T-904), so a worker, the API or another package cannot pick up client code.',
      severity: 'error',
      from: {
        path: '(^|/)(apps|packages)/',
        pathNot: [`${PKG}app-client/`, '(^|/)apps/(web|mobile)/'],
      },
      to: { path: `${PKG}app-client/` },
    },
    {
      name: 'no-llm-gateway-internals',
      comment:
        'Only the public entry (src/index.ts) and the test doubles (src/testing.ts, see ai-consent-test-double-only-in-tests) of llm-gateway may be imported from outside.',
      severity: 'error',
      from: { pathNot: `${PKG}llm-gateway/` },
      to: { path: `${PKG}llm-gateway/`, pathNot: `${PKG}llm-gateway/src/(index|testing)\\.ts$` },
    },
    {
      name: 'ai-consent-test-double-only-in-tests',
      comment:
        'T-924: allowAllConsent() and the other consent doubles live in llm-gateway/src/testing.ts and only test code may import them, so production cannot satisfy the required consent port with an allow-all.',
      severity: 'error',
      from: {
        pathNot: [
          `${PKG}llm-gateway/`,
          '\\.test\\.ts$',
          '(^|/)__tests__/',
          '(^|/)test-support\\.ts$',
        ],
      },
      to: { path: `${PKG}llm-gateway/src/testing\\.ts$` },
    },
    {
      name: 'visitor-sessions-stay-in-start',
      comment:
        'T-869 D3: only the code of the start page and of the offer after sign-in looks a visitor up from the start cookie. Every other route gets at it through the services in deps, so none can read what somebody said before signing in.',
      severity: 'error',
      from: {
        path: '(^|/)apps/api/src/',
        pathNot: ['(^|/)apps/api/src/start/', '\\.test\\.ts$'],
      },
      to: { path: '(^|/)apps/api/src/start/(session|offer|offer-bind|claim-store)\\.ts$' },
    },
    {
      name: 'no-apps-cross-import',
      comment:
        'Apps do not import each other; share code through packages. One exemption (T-910 test 4): apps/api/test/auth/mobile-session.test.ts drives the phone session core in apps/mobile/src/session against the real API. It is that single file, so any other apps/api file importing apps/mobile still fails (tools/boundaries self-test).',
      severity: 'error',
      from: {
        path: '(^|/)apps/([^/]+)/',
        // T-910: exactly one test file, never a pattern.
        pathNot: '(^|/)apps/api/test/auth/mobile-session\\.test\\.ts$',
      },
      to: { path: '(^|/)apps/([^/]+)/', pathNot: '(^|/)apps/$2/' },
    },
    {
      name: 'resume-sandbox-isolated',
      comment:
        'The resume extraction sandbox (T-203, TM-FIL-01) runs with no network and no credentials: its code may not import workspace packages, database, workflow or AWS clients. build.ts, run-local.ts and tests are host-side.',
      severity: 'error',
      from: {
        path: '(^|/)apps/workers/src/resume/sandbox/',
        pathNot:
          '(^|/)apps/workers/src/resume/sandbox/(__tests__/|build\\.ts$|run-local\\.ts$|.*\\.test\\.ts$)',
      },
      to: {
        path: `${PKG}|(^|/)node_modules/(pg|drizzle-orm|@aws-sdk|@dbos-inc|esbuild)(/|$)|(^|/)apps/workers/src/(?!resume/sandbox/)`,
      },
    },
    {
      name: 'extension-never-reaches-the-submit-step',
      comment:
        'T-408 §8, T-957 section 7: the browser extension never reaches the submit step of the cloud runner, and holds no server code (database, keys, model gateway). The built-bundle test checks what ships.',
      severity: 'error',
      from: { path: '(^|/)apps/extension/', pathNot: '\\.test\\.ts$' },
      to: {
        path: [
          `${PKG}ats-core/src/run/submit\\.ts$`,
          `${PKG}db/`,
          `${PKG}crypto/`,
          `${PKG}llm-gateway/`,
        ],
      },
    },
    {
      name: 'extension-submits-only-from-send-click',
      comment:
        'T-957 section 7 (AC 6): content/send-click.ts presses Submit, and only the content script entries load it.',
      severity: 'error',
      from: {
        path: '(^|/)apps/extension/',
        pathNot: '(^|/)src/content/(greenhouse|lever|ashby)\\.ts$|\\.test\\.ts$',
      },
      to: { path: '(^|/)apps/extension/src/content/send-click\\.ts$' },
    },
    {
      name: 'extension-asks-for-a-press-only-after-go',
      comment:
        'T-957 section 7 (AC 6): background/send/redeem.ts asks for the press right after the server says go, and only the send worker loads it.',
      severity: 'error',
      from: {
        path: '(^|/)apps/extension/',
        pathNot: '(^|/)src/background/send/run\\.ts$|\\.test\\.ts$',
      },
      to: { path: '(^|/)apps/extension/src/background/send/redeem\\.ts$' },
    },
    {
      name: 'step-fill-never-navigates',
      comment:
        'T-754 D3 (AC 1, ADR-0040 limit 1): on systems where the person sends, the step filler holds no code that can press Next, Save or Submit. Nothing it imports, directly or through other modules, may reach the form executor, the submit step, a driver with click(selector), the adapter interface, the ats-core barrel that exports them, or the send-capable content scripts. The built-bundle test checks what ships.',
      severity: 'error',
      from: {
        path: [`${PKG}ats-core/src/step/`, '(^|/)apps/extension/src/step/'],
        pathNot: '\\.test\\.ts$',
      },
      to: {
        path: [
          `${PKG}ats-core/src/run/`,
          `${PKG}ats-core/src/driver/(dom|playwright)\\.ts$`,
          `${PKG}ats-core/src/adapter\\.ts$`,
          `${PKG}ats-core/src/index\\.ts$`,
          '(^|/)apps/extension/src/content/',
          // T-957: the worker that asks a page to press Submit after the server's go.
          '(^|/)apps/extension/src/background/send/',
        ],
        reachable: true,
      },
    },
    {
      name: 'copy-sheet-never-reaches-a-model',
      comment:
        'T-732 §4: the copy-sheet service decrypts S3 answers for their owner, so nothing it imports, directly or through other modules, may reach the model gateway.',
      severity: 'error',
      from: { path: '(^|/)apps/api/src/(copy-sheet/service|answers/reveal-budget)\\.ts$' },
      to: { path: `${PKG}llm-gateway/`, reachable: true },
    },
    {
      name: 'gmail-role-imports-no-hostile-web-parsers',
      comment:
        'CO-18 (TM-INB-01): the gmail role opens refresh tokens and parses only email. Nothing its composition imports, directly or through other modules, may reach the crawler, ATS, resume or sources code, so a parser bug there cannot run next to the tokens.',
      severity: 'error',
      from: { path: '(^|/)apps/workers/src/runtime/boot-gmail\\.ts$' },
      to: {
        path: [
          `${PKG}(sources|ats-core|ats-adapters|intents|files|speech|agents|documents)/`,
          '(^|/)apps/workers/src/(resume|discovery|registry|enrich|files|auto-runner|agents|match|draft|answers)/',
        ],
        reachable: true,
      },
    },
    {
      name: 'mail-service-imports-no-other-work',
      comment:
        'T-1014 (T-1013 section 3.3): the mail service reads strangers\' mail under a login of its own. Nothing it imports may reach the crawler, ATS, resume, billing or agents code, whose data its login may not see.',
      severity: 'error',
      from: { path: '(^|/)apps/workers/src/mail-main\\.ts$' },
      to: {
        path: [
          `${PKG}(sources|ats-adapters|intents|files|speech|agents|documents|billing)/`,
          '(^|/)apps/workers/src/(resume|discovery|registry|enrich|files|auto-runner|agents|match|draft|answers)/',
        ],
        reachable: true,
      },
    },
    {
      name: 'admin-imports-only-support-db',
      comment:
        'apps/admin has no standing data access (T-512): from packages/db it may import only src/support.ts; it may not import crypto or llm-gateway at all, and from packages/intents only the employer rules (T-968), whose modules reach neither.',
      severity: 'error',
      from: { path: '(^|/)apps/admin/', pathNot: '\\.test\\.ts$' },
      to: {
        path: [`${PKG}crypto/`, `${PKG}llm-gateway/`, `${PKG}db/`, `${PKG}intents/`],
        pathNot: [`${PKG}db/src/support\\.ts$`, `${PKG}intents/src/employer/index\\.ts$`],
      },
    },
    {
      name: 'mobile-imports-only-contracts-core-app-client',
      comment:
        'apps/mobile (T-903) may import packages/contracts, packages/core and packages/app-client and nothing else from the workspace: no db, crypto, llm-gateway or server code can reach a phone. Its npm dependencies are held to an allowlist by tools/ci/mobile-deps.test.ts.',
      severity: 'error',
      from: { path: '(^|/)apps/mobile/' },
      to: {
        path: `${PKG}`,
        pathNot: [`${PKG}contracts/`, `${PKG}core/`, `${PKG}app-client/`],
      },
    },
    {
      name: 'no-production-imports-fixtures',
      comment:
        'Production code never imports test fixtures (T-728 D12 amendment): the scripted model answers in fixtures/llm-script load only through a computed dev-only import. Tests may, and so may the runner soak harness (a loopback dev tool, T-409).',
      severity: 'error',
      from: {
        path: '(^|/)(apps|packages)/',
        pathNot: [
          '\\.(test|int\\.test|e2e\\.test|system\\.test)\\.tsx?$',
          '(^|/)(__tests__|test|e2e)/',
          '(^|/)apps/runner/src/soak/',
        ],
      },
      // Top-level fixtures/ only (the self-test tree itself lives under tools/boundaries/fixtures).
      to: { path: ['^fixtures/', '(^|/)fixtures/llm-script/'] },
    },
    {
      name: 'soak-imports-only-fixtures-ats',
      comment:
        'The runner soak harness (T-409) may import the fake ATS fixtures and nothing else under fixtures/, never the scripted model answers.',
      severity: 'error',
      from: { path: '(^|/)apps/runner/src/soak/' },
      to: { path: ['^fixtures/', '(^|/)fixtures/llm-script/'], pathNot: '^fixtures/ats/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    // Workspace packages export TypeScript sources ("exports": {".": "./src/index.ts"}).
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
    exclude: { path: '(^|/)(dist|node_modules|\\.next|\\.stryker-tmp)/|(^|/)next-env\\.d\\.ts$' },
  },
};
