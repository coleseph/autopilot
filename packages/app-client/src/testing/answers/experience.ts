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
const NOTE = {
  id: ID,
  label: 'club',
  status: 'ready',
  round: 1,
  question: null,
  errorCode: null,
  text: 'I ran the food drive for my club.',
  reading: {
    title: 'Food drive',
    organisation: null,
    start: null,
    end: null,
    facts: [{ ref: 0, text: 'I ran the food drive for my club.', about: 'did' }],
  },
  expiresAt: '2026-12-20T00:00:00.000Z',
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^POST \/v1\/experience\/notes$/u, { ...NOTE, status: 'reading', reading: null }],
  [/^GET \/v1\/experience\/notes\/current$/u, { note: NOTE }],
  [/^POST \/v1\/experience\/notes\/[^/]+\/(answer|confirm)$/u, NOTE],
  [/^DELETE \/v1\/experience\/notes\/[^/]+$/u, { deleted: true }],
  [
    /^GET \/v1\/experience\/resume$/u,
    {
      sections: [
        {
          itemId: ID,
          kind: 'volunteer',
          title: 'Food drive',
          employer: null,
          startDate: null,
          endDate: null,
          isCurrent: false,
          lines: [{ factId: ID, text: 'I ran the food drive for my club.' }],
        },
      ],
      skills: [],
      leftOut: [],
    },
  ],
  [
    /^GET \/v1\/experience\/resume\/file$/u,
    {
      filename: 'resume.pdf',
      mimeType: 'application/pdf',
      sha256: 'a'.repeat(64),
      size: 4,
      contentBase64: 'AAAAAA==',
    },
  ],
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
