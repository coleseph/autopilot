/** Experience bank scenarios (T-922): a role with a fresh and a verified fact, through the real contracts. */
import type { ExperienceBank, ExperienceFact } from '@autopilot/contracts';
import { fail, defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

function bankState() {
  const s = seeded(3);
  const itemId = s.id();
  const fact = (over: Partial<ExperienceFact>): ExperienceFact => ({
    id: s.id(),
    itemId,
    text: '',
    metric: null,
    tools: [],
    origin: 'resume',
    verified: false,
    neverUse: false,
    isPublic: false,
    isNew: false,
    userEdited: false,
    hasSource: true,
    ...over,
  });
  const facts = [
    fact({ text: 'Cut the build time by 40 percent', isNew: true }),
    fact({ text: 'Led a team of four engineers', verified: true }),
  ];
  const bank: ExperienceBank = {
    items: [
      {
        id: itemId,
        kind: 'role',
        origin: 'resume',
        employer: 'Acme',
        title: 'Senior engineer',
        location: null,
        employmentType: null,
        start: { date: '2021-03-01', precision: 'month' },
        end: null,
        isCurrent: true,
        facts,
      },
    ],
    otherFacts: [],
    projects: [],
    skills: [{ id: s.id(), name: 'TypeScript', level: null, years: null }],
    latestImportId: null,
  };
  return { bank, facts };
}

export const experienceBasic = defineScenario({
  name: 'experience.basic',
  state: bankState,
  handlers: {
    'experience.get': (_req, state) => state.bank,
  },
});

export const experienceEmpty = defineScenario({
  name: 'experience.empty',
  state: () => ({}),
  handlers: {
    'experience.get': { items: [], otherFacts: [], projects: [], skills: [], latestImportId: null },
  },
});

export const experienceVerify = defineScenario({
  name: 'experience.verify',
  state: bankState,
  handlers: {
    'experience.get': (_req, state) => state.bank,
    'experience.factUpdate': (req, state) => {
      const found = state.facts.find((f) => f.id === req.params.factId);
      if (!found) return fail('not_found');
      Object.assign(found, req.body, { isNew: false });
      return found;
    },
  },
});

export const EXPERIENCE_SCENARIOS = [experienceBasic, experienceEmpty, experienceVerify] as const;
