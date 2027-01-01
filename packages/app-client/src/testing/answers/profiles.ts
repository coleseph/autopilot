// Fake answers for the Profiles routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const PROFILE = {
  id: ID,
  name: 'Backend',
  isDefault: false,
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  titles: [],
  resumeVariants: [],
};
const PREFERENCES = {
  profileId: ID,
  compFloor: null,
  compTarget: null,
  compCurrency: 'USD',
  compBasis: 'base',
  locations: [],
  workModes: ['remote'],
  workTypes: [],
  careerStage: null,
  graduation: null,
  relocationOk: null,
  companySizes: [],
  industries: [],
  excludedCompanies: [],
  unresolvedCompanyNames: [],
  visaSponsorshipNeeded: null,
  startDate: null,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  // GET /v1/profiles is answered by the Jobs section's fake (an empty list).
  [/^POST \/v1\/profiles$/u, PROFILE],
  [/^GET \/v1\/profiles\/[^/]+$/u, PROFILE],
  [/^PATCH \/v1\/profiles\/[^/]+$/u, PROFILE],
  [/^POST \/v1\/profiles\/[^/]+\/(duplicate|archive|make-default)$/u, PROFILE],
  [/^PUT \/v1\/profiles\/[^/]+\/titles$/u, PROFILE],
  [/^GET \/v1\/catalog\/titles$/u, { hits: [], attributions: [] }],
  [/^(GET|PUT) \/v1\/profiles\/[^/]+\/preferences$/u, PREFERENCES],
  [
    /^GET \/v1\/profiles\/[^/]+\/resolved$/u,
    {
      settings: { autonomy: 'manual', dailyCap: 5, weeklyCap: 20, fitThreshold: 0.6 },
      allowance: { day: 5, week: 20 },
      intents: [],
      ignoredOverrides: [],
    },
  ],
  [
    /^PUT \/v1\/profiles\/[^/]+\/overrides\/[^/]+$/u,
    { intentKey: 'work_authorization', confirmedAt: '2026-12-19T00:00:00.000Z' },
  ],
  [/^DELETE \/v1\/profiles\/[^/]+\/overrides\/[^/]+$/u, { deleted: true }],
];
