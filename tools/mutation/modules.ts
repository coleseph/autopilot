// T-816: the invariant carriers under mutation testing (docs/plan/08 T-816, F-41). Each module lists the source
// it mutates and the unit tests that guard it, as repo-relative globs. tools/mutation/floors.json holds each
// module's recorded score, and tools/mutation/survivors.json the reason for every mutant that survives.
export interface MutationModule {
  readonly mutate: readonly string[];
  readonly tests: readonly string[];
}

export const MODULES: Readonly<Record<string, MutationModule>> = {
  'state-machine': {
    mutate: ['packages/core/src/state-machine/**/*.ts'],
    tests: ['packages/core/src/state-machine/**/*.test.ts'],
  },
  policy: {
    mutate: ['packages/core/src/policy/**/*.ts'],
    tests: ['packages/core/src/policy/**/*.test.ts'],
  },
  // Provenance, split in two so each PR job stays well under its 10-minute budget. A new file in the
  // directory falls into provenance-checks.
  provenance: {
    mutate: ['packages/core/src/provenance/claims.ts'],
    tests: ['packages/core/src/provenance/**/*.test.ts'],
  },
  'provenance-checks': {
    mutate: ['packages/core/src/provenance/**/*.ts', '!packages/core/src/provenance/claims.ts'],
    tests: ['packages/core/src/provenance/**/*.test.ts'],
  },
  'submit-guard': {
    mutate: ['packages/ats-core/src/guard/**/*.ts'],
    tests: [
      'packages/ats-core/src/guard/**/*.test.ts',
      // The egress guard's own tests live with the workers' network setup (T-008).
      'apps/workers/src/net/egress.test.ts',
    ],
  },
  crypto: {
    mutate: ['packages/crypto/src/**/*.ts'],
    tests: ['packages/crypto/src/**/*.test.ts'],
  },
  // The API's route rules, split in two so each PR job stays well under its 10-minute budget.
  'api-authz': {
    mutate: ['apps/api/src/routing/authz.ts', 'apps/api/src/routing/subject.ts'],
    tests: [
      'apps/api/test/authz-rules.oracle.test.ts',
      'apps/api/test/subject-binding.test.ts',
      'apps/api/test/kms-subject.test.ts',
    ],
  },
  'api-routing': {
    mutate: ['apps/api/src/routing/defineRoute.ts'],
    tests: [
      'apps/api/test/defineRoute.test.ts',
      'apps/api/test/defineRoute.mutants.test.ts',
      'apps/api/test/defineRoute.requests.mutants.test.ts',
      'apps/api/test/behaviour.test.ts',
      'apps/api/test/authz-matrix.test.ts',
      'apps/api/test/pending-deletion-routes.test.ts',
      'apps/api/test/csp-report.test.ts',
      'apps/api/test/subject-binding.test.ts',
    ],
  },
};
