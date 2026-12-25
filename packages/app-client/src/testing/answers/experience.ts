// Fake answers for the Experience routes (T-905, for T-922).
import { ID } from './shared.js';

const FACT = {
  id: ID,
  itemId: ID,
  text: 'Cut the build time by 40 percent',
  metric: null,
  tools: [],
  origin: 'resume',
  verified: false,
  neverUse: false,
  isPublic: false,
  isNew: true,
  userEdited: false,
  hasSource: true,
};
const ITEM = {
  id: ID,
  kind: 'role',
  origin: 'resume',
  employer: 'Acme',
  title: 'Engineer',
  location: null,
  employmentType: null,
  start: { date: '2021-03-01', precision: 'month' },
  end: null,
  isCurrent: true,
  facts: [FACT],
};
const IMPORT = {
  id: ID,
  fileId: ID,
  status: 'review',
  errorCode: null,
  nameCheck: null,
  stats: { new: 1 },
  createdAt: '2026-12-19T00:00:00.000Z',
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/experience$/u,
    { items: [ITEM], otherFacts: [], projects: [], skills: [], latestImportId: ID },
  ],
  [
    /^GET \/v1\/experience\/facts\/[^/]+\/source$/u,
    {
      status: 'available',
      importId: ID,
      before: 'Earlier, ',
      quote: 'cut the build time',
      after: '.',
    },
  ],
  [/^PATCH \/v1\/experience\/facts\/[^/]+$/u, { ...FACT, verified: true }],
  [/^DELETE \/v1\/experience\/(facts|items)\/[^/]+$/u, { deleted: true }],
  [/^POST \/v1\/experience\/facts$/u, FACT],
  [/^POST \/v1\/experience\/items$/u, ITEM],
  [/^PATCH \/v1\/experience\/items\/[^/]+$/u, ITEM],
  [/^POST \/v1\/experience\/imports$/u, { ...IMPORT, status: 'queued' }],
  [/^GET \/v1\/experience\/imports\/[^/]+$/u, IMPORT],
];
