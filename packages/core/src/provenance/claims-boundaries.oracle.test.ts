/**
 * T-816: the claim checker oracle's second pass, the boundaries the first corpus left open (drift ratios,
 * acronyms and dotted names, sentence starts, allowed-entity history). Same format and review rule as
 * claims.oracle.test.ts; regenerate with
 * `npx vitest run --project unit packages/core/src/provenance/claims-boundaries.oracle.test.ts -u`.
 */
import { describe, expect, it } from 'vitest';
import { caseLines, type Case } from './__tests__/claims-oracle.js';

const CASES: readonly Case[] = [
  // Second pass (T-816): boundaries the first corpus left open.
  [
    'drift 4 of many words',
    'Designed and shipped the reporting pipeline for finance analysts with alpha beta gamma delta.',
    ['f-words'],
    {},
  ],
  ['drift 4 of few words', 'Designed alpha beta gamma delta.', ['f-words'], {}],
  [
    'drift 7 of many words',
    'Designed and shipped the reporting pipeline for finance analysts alpha beta gamma delta epsilon zeta eta.',
    ['f-words'],
    {},
  ],
  ['drift 7 of few words', 'Designed alpha beta gamma delta epsilon zeta eta.', ['f-words'], {}],
  ['drift 6 of few words', 'Designed alpha beta gamma delta epsilon zeta.', ['f-words'], {}],
  [
    'drift 5 of 10 words',
    'Designed shipped reporting pipeline finance alpha beta gamma delta epsilon.',
    ['f-words'],
    {},
  ],
  [
    'drift 7 of 14 words',
    'Designed shipped reporting pipeline finance analysts reporting alpha beta gamma delta epsilon zeta eta.',
    ['f-words'],
    {},
  ],
  ['metric exact', 'Cut build time by 40% for the mobile team.', ['f-metric'], {}],
  ['metric off by one', 'Cut build time by 41% for the mobile team.', ['f-metric'], {}],
  ['metric close', 'Cut build time by 40.000000001% for the mobile team.', ['f-metric'], {}],
  ['acronym two letters', 'Ran deployments on GCP for the platform.', ['f-tools'], {}],
  ['acronym with ampersand', 'Ran deployments for the R&D platform.', ['f-tools'], {}],
  ['capital then digits', 'Ran deployments for the platform on A1 hosts.', ['f-tools'], {}],
  [
    'one capital word mid sentence',
    'Ran deployments for the platform at Initech.',
    ['f-tools'],
    {},
  ],
  [
    'capital word after a sentence end',
    'Ran deployments. Initech used the platform.',
    ['f-tools'],
    {},
  ],
  [
    'ordinary word after a sentence end',
    'Ran deployments. Platform deployments ran daily.',
    ['f-tools'],
    {},
  ],
  ['common initial after a sentence end', 'Ran deployments. Built the platform.', ['f-tools'], {}],
  ['adverb after a sentence end', 'Ran deployments. Quickly ran the platform.', ['f-tools'], {}],
  ['dotted name supported', 'Ran deployments for the platform with Node.js.', ['f-tools'], {}],
  ['dotted name unsupported', 'Ran deployments for the platform with Vue.js.', ['f-tools'], {}],
  ['domain inside a word', 'Ran deployments for the platform at xexample.comx.', ['f-tools'], {}],
  ['link mid word', 'Ran deployments for the platform via xhttps://a.test.', ['f-tools'], {}],
  ['www mid word', 'Ran deployments for the platform at awww.a.test.', ['f-tools'], {}],
  ['email address', 'Ran deployments for the platform with ops@a.test.', ['f-tools'], {}],
  ['extra spaces', 'Ran   deployments  for the   platform.', ['f-tools'], {}],
  [
    'supported tool trailing dot',
    'Ran deployments for the platform on Kubernetes.',
    ['f-tools'],
    {},
  ],
  [
    'allowed entity, worked',
    'Worked with the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, used (short ed)',
    'Used the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, shipped',
    'Shipped the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  ['allowed entity, am', 'I am at Globex.', ['f-tools'], { allowedEntities: ['Globex'] }],
  ['allowed entity, joined', 'Joined Globex.', ['f-tools'], { allowedEntities: ['Globex'] }],
  ['allowed entity, join', 'Join Globex.', ['f-tools'], { allowedEntities: ['Globex'] }],
  [
    'allowed entity, works',
    'Globex works with the platform team.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, to work',
    'Want to work at Globex.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, no history',
    'Excited about the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  ['allowed entity, empty entity', 'Shipped the platform.', ['f-tools'], { allowedEntities: [''] }],
  [
    'allowed entity, two words',
    'Shipped Globex Labs tooling.',
    ['f-tools'],
    { allowedEntities: ['Globex Labs'] },
  ],
  [
    'allowed entity, supported',
    'Worked at Acme on search.',
    ['f-acme'],
    { allowedEntities: ['Acme'] },
  ],
  // Drift ratio boundaries: distinct nouns that stem to themselves, n supported plus m extra.
  [
    'drift 7 extra of 17',
    'Billing ledger search queue cache index kernel router parser compiler alpha beta gamma delta epsilon zeta theta.',
    ['f-nouns'],
    {},
  ],
  [
    'drift 7 extra of 14',
    'Billing ledger search queue cache index kernel alpha beta gamma delta epsilon zeta theta.',
    ['f-nouns'],
    {},
  ],
  [
    'drift 4 extra of 14',
    'Billing ledger search queue cache index kernel router parser compiler alpha beta gamma delta.',
    ['f-nouns'],
    {},
  ],
  [
    'drift 6 extra of 20',
    'Billing ledger search queue cache index kernel router parser compiler schema tensor socket vector alpha beta gamma delta epsilon zeta.',
    ['f-nouns'],
    {},
  ],
  [
    'drift 4 extra of 13',
    'Billing ledger search queue cache index kernel router parser alpha beta gamma delta.',
    ['f-nouns'],
    {},
  ],
  [
    'zero with a null metric',
    'Cut build time to 0 minutes for the mobile team.',
    ['f-nullmetric'],
    {},
  ],
  [
    'common word capitalised mid sentence',
    'Ran deployments for the Security platform.',
    ['f-tools'],
    {},
  ],
  [
    'dot inside a word then common capital',
    'Ran deployments.x Security platform.',
    ['f-tools'],
    {},
  ],
  [
    'two-letter acronym of a common word first',
    'AT deployments ran for the platform.',
    ['f-tools'],
    {},
  ],
  [
    'dotted name with a digit tail end',
    'Ran deployments for the platform with lib.v2.',
    ['f-tools'],
    {},
  ],
  [
    'name a fact ends a sentence with',
    'Used Elasticsearch on the search team at Acme.',
    ['f-acme'],
    {},
  ],
  // Acronyms and dotted names matter where the capital-word rule does not reach: a sentence's first
  // word that reads as a common word, and lower-case words.
  ['acronym of a common word first', 'OPS ran deployments for the platform.', ['f-tools'], {}],
  ['acronym ending in ed first', 'LED deployments for the platform.', ['f-tools'], {}],
  [
    'plural acronym of a common word first',
    'WEBs ran deployments for the platform.',
    ['f-tools'],
    {},
  ],
  ['capitalised common word first', 'Ops ran deployments for the platform.', ['f-tools'], {}],
  [
    'acronym with a lower-case tail first',
    'OPSx ran deployments for the platform.',
    ['f-tools'],
    {},
  ],
  [
    'acronym with a lower-case head first',
    'xOPS ran deployments for the platform.',
    ['f-tools'],
    {},
  ],
  ['acronym with a digit first', 'O2 ran deployments for the platform.', ['f-tools'], {}],
  ['lower-case dotted name', 'Ran deployments for the platform with vue.js.', ['f-tools'], {}],
  ['lower-case domain', 'Ran deployments for the platform on example.com.', ['f-tools'], {}],
  [
    'lower-case dotted name with digits',
    'Ran deployments for the platform with web3.js.',
    ['f-tools'],
    {},
  ],
  [
    'dotted name with a digit head',
    'Ran deployments for the platform with 3d.js.',
    ['f-tools'],
    {},
  ],
  [
    'dotted name with a digit tail',
    'Ran deployments for the platform with node.2.',
    ['f-tools'],
    {},
  ],
  ['lower-case word, no dot', 'Ran deployments for the platform with vuejs.', ['f-tools'], {}],
  // The dotted-name shape covers the whole word: a part of it is not a name.
  [
    'dotted tail after an underscore',
    'Ran deployments for the platform with my_tool.js.',
    ['f-tools'],
    {},
  ],
  [
    'dotted head before an underscore',
    'Ran deployments for the platform with vue.js_old.',
    ['f-tools'],
    {},
  ],
  [
    'sentence end then capital word, double space',
    'Ran deployments.  Initech used the platform.',
    ['f-tools'],
    {},
  ],
  ['colon then capital word', 'Ran deployments: Initech used the platform.', ['f-tools'], {}],
  [
    'dot inside a word then capital',
    'Ran deployments.x Initech used the platform.',
    ['f-tools'],
    {},
  ],
  ['weekday first word', 'Monday deployments ran for the platform.', ['f-tools'], {}],
  ['preposition first word', 'With Kubernetes ran deployments for the platform.', ['f-tools'], {}],
  ['role noun first word', 'Engineer who ran deployments for the platform.', ['f-tools'], {}],
  ['common verb first word', 'Helps run deployments for the platform.', ['f-tools'], {}],
  ['ing word first', 'Running deployments for the platform.', ['f-tools'], {}],
  ['ly word first', 'Reliably ran deployments for the platform.', ['f-tools'], {}],
  ['ed inside a word first', 'Edgecase deployments ran for the platform.', ['f-tools'], {}],
  ['www link first', 'www.a.test ran deployments.', ['f-tools'], {}],
  ['metric fact without a value', 'Cut build time by 40% for the mobile team.', ['f-nometric'], {}],
  [
    'metric fact with a null value',
    'Cut build time by 40% for the mobile team.',
    ['f-nullmetric'],
    {},
  ],
  [
    'allowed entity, longer ed word',
    'Reported the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, five letter ed',
    'Freed the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, edited prefix',
    'Edgy Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, currently',
    'Currently on the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, working',
    'Working on the Globex platform.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity, hyphen word',
    'Globex-scale deployments.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  [
    'allowed entity with space split',
    'Ran deployments for Globex  Labs.',
    ['f-tools'],
    { allowedEntities: ['Globex  Labs'] },
  ],
  // An attitude word must not hide a history claim: nouns and verbs of past or returning work block.
  ...[
    'Inspired by my time at Globex, building search.',
    'Impressed with Globex during my internship there.',
    'Excited to rejoin Globex.',
    'Thrilled to return to Globex.',
    'Excited to be back at Globex.',
    'Delighted to work with Globex again.',
    'Interested in Globex after years there.',
    'Pleased to be a former Globex engineer.',
    'Excited about my years at Globex.',
    // A first-person possessive or object with the entity claims a tie to it, whatever the noun.
    'Inspired by my days at Globex.',
    'Inspired by my Globex projects.',
    'Excited about Globex since my role there.',
    'Excited about Globex, my old employer.',
    'Excited to my old Globex team.',
    'My Globex badge, eager to grow.',
    'Globex is where our team grows.',
    'Globex suits me.',
    'Globex hosts us.',
    'The Globex seat is mine.',
    'The Globex badge is ours.',
    // With a first-person word, only an entity that is the destination ("to Globex", "join Globex")
    // is forward-looking; a "to <verb>" earlier in the sentence does not clear the tie.
    'Excited to share my Globex projects.',
    'Excited to talk about my projects at Globex.',
    'Grateful to the Globex team for my growth.',
    'Excited to bring my experience from Globex.',
    'Excited to bring my skills from Globex to Initech.',
    // Every mention must be a destination, not just one.
    'Excited to bring my skills to Globex, as at Globex before.',
    // A destination alone is not forward-looking: the "to <verb>" wish must come first.
    'I owe my career to Globex.',
    'My heart belongs to Globex.',
    // "to my" is not the wish form, even with a destination later.
    'Excited to my team, bringing skills to Globex.',
  ].map((text): Case => [
    `allowed entity, history: ${text}`,
    text,
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ]),
  // An entity with no letters still has the tie rule applied, never a crash.
  ['allowed entity, digits only', 'My 1999 badge.', ['f-tools'], { allowedEntities: ['1999'] }],
  // With no letter head there is no mention, so even a wish form keeps the tie.
  [
    'allowed entity, digits only, wish form',
    'Excited to bring my skills to 1999.',
    ['f-tools'],
    { allowedEntities: ['1999'] },
  ],
  // The forward-looking attitude form stays ok: "to <verb> ... <entity>".
  ...[
    'Excited to join Globex.',
    'Excited to build search at Globex.',
    'Excited to bring my search skills to Globex.',
    'Excited to join Globex with my team.',
  ].map((text): Case => [
    `allowed entity, forward: ${text}`,
    text,
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ]),
  // Every attitude preposition, an attitude word at the end, and every -ed word that is never past.
  ...['to', 'by', 'about', 'in', 'with', 'for', 'at'].map((prep): Case => [
    `allowed entity, excited ${prep}`,
    `Excited ${prep} the Globex platform.`,
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ]),
  [
    'allowed entity, attitude word last',
    'The Globex platform has me excited.',
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ],
  ...['hundred', 'speed', 'embed', 'exceed', 'proceed', 'succeed', 'indeed'].map((word): Case => [
    `allowed entity, never past: ${word}`,
    `The Globex platform: ${word}.`,
    ['f-tools'],
    { allowedEntities: ['Globex'] },
  ]),
];

describe('claim checker boundaries oracle (T-816)', () => {
  it('matches the reviewed golden file', async () => {
    const out = [
      '# checkClaim, second pass: label: issues (code/severity/detail)',
      ...caseLines(CASES),
    ];
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('__golden__/claims-boundaries.txt');
  });
});
