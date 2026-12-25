/**
 * T-816: document validation and assembly over the fixed corpus in __tests__/document-oracle.ts, as a
 * reviewed golden file (terms, helpers, selection and the route input are in document.oracle.test.ts).
 * Review `__golden__/document-validate.txt` line by line when it changes. Regenerate with
 * `npx vitest run --project unit packages/core/src/provenance/document-validate.oracle.test.ts -u`.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_BULLETS_PER_SECTION,
  assembleTailoredResume,
  dropFailingBullets,
  selectFacts,
  validateTailoredResume,
  type TailoredResume,
} from './index.js';
import { j, ROLES, FACTS, CTX, CTX_NO_VOICE, header, role } from './__tests__/document-oracle.js';

function validateSection(): string[] {
  const out = ['', '# validateTailoredResume'];
  const ok = {
    roleId: 'r-now',
    header: header(role('r-now')),
    bullets: [{ text: 'Built the billing service in Go.', factIds: ['f-go'] }],
  };
  const firstOk = ok.bullets[0] as (typeof ok.bullets)[number];

  const docs: [string, TailoredResume][] = [
    ['empty', { sections: [], skills: [] }],
    [
      'clean',
      {
        summary: { text: 'Built the billing service in Go.', factIds: ['f-go'] },
        sections: [ok],
        skills: ['TypeScript', 'Kubernetes', 'GO'],
      },
    ],
    [
      'bad summary',
      {
        summary: { text: 'Led the billing service in Go.', factIds: ['f-go'] },
        sections: [ok],
        skills: [],
      },
    ],
    ['unknown role', { sections: [{ ...ok, roleId: 'r-nope' }], skills: [] }],
    ['duplicate role', { sections: [ok, ok], skills: [] }],
    [
      'title case and spacing',
      { sections: [{ ...ok, header: { ...ok.header, title: '  staff   ENGINEER ' } }], skills: [] },
    ],
    [
      'title changed',
      { sections: [{ ...ok, header: { ...ok.header, title: 'Principal Engineer' } }], skills: [] },
    ],
    [
      'employer added',
      { sections: [{ ...ok, header: { ...ok.header, employer: 'Globex' } }], skills: [] },
    ],
    [
      'employer removed',
      {
        sections: [
          {
            roleId: 'r-mid',
            header: { ...header(role('r-mid')), employer: null },
            bullets: [{ text: 'Built search in Go with Kubernetes.', factIds: ['f-mid'] }],
          },
        ],
        skills: [],
      },
    ],
    [
      'start changed',
      { sections: [{ ...ok, header: { ...ok.header, startDate: '2019-01-01' } }], skills: [] },
    ],
    [
      'end changed',
      { sections: [{ ...ok, header: { ...ok.header, endDate: '2024-01-01' } }], skills: [] },
    ],
    [
      'current flag changed',
      { sections: [{ ...ok, header: { ...ok.header, isCurrent: false } }], skills: [] },
    ],
    [
      'bullets at the cap',
      {
        sections: [
          { ...ok, bullets: Array.from({ length: MAX_BULLETS_PER_SECTION }, () => firstOk) },
        ],
        skills: [],
      },
    ],
    [
      'bullets over the cap',
      {
        sections: [
          {
            ...ok,
            bullets: Array.from({ length: MAX_BULLETS_PER_SECTION + 1 }, () => firstOk),
          },
        ],
        skills: [],
      },
    ],
    [
      'cross role bullet',
      {
        sections: [
          { ...ok, bullets: [{ text: 'Built search in Go with Kubernetes.', factIds: ['f-mid'] }] },
        ],
        skills: [],
      },
    ],
    ['skill from posting only', { sections: [ok], skills: ['Rust'] }],
    ['skill from a fact tool', { sections: [ok], skills: ['kubernetes'] }],
    [
      'term in 3 claims',
      {
        sections: [{ ...ok, bullets: [firstOk, firstOk, firstOk] }],
        skills: [],
      },
    ],
    [
      'term in 4 claims',
      {
        sections: [{ ...ok, bullets: [firstOk, firstOk, firstOk, firstOk] }],
        skills: [],
      },
    ],
    [
      'voice warning only',
      {
        sections: [
          {
            ...ok,
            bullets: [{ text: 'Built the billing service \u2014 in Go.', factIds: ['f-go'] }],
          },
        ],
        skills: [],
      },
    ],
    [
      'half clean',
      {
        sections: [{ ...ok, bullets: [firstOk, { text: 'Led it in Go.', factIds: ['f-go'] }] }],
        skills: [],
      },
    ],
  ];
  for (const [label, doc] of docs) out.push(`${label}: ${j(validateTailoredResume(doc, CTX))}`);
  out.push(
    `no voice in context: ${j(validateTailoredResume((docs[19] as (typeof docs)[number])[1], CTX_NO_VOICE))}`,
  );

  out.push('', '# dropFailingBullets');
  for (const [label, doc] of docs.filter(([l]) =>
    ['clean', 'bad summary', 'cross role bullet', 'half clean', 'voice warning only'].includes(l),
  )) {
    const r = dropFailingBullets(doc, CTX);
    out.push(
      `${label}: dropped=${String(r.dropped)} summary=${j(r.doc.summary ?? null)} bullets=${j(r.doc.sections.map((s) => s.bullets.length))} ok=${String(r.report.ok)}`,
    );
  }
  return out;
}

function assembleSection(): string[] {
  const out = ['', '# assembleTailoredResume'];
  const sel = selectFacts(FACTS, ROLES, CTX.postingTerms, { maxRoles: 3 });
  const drafts = {
    'model bullets kept': {
      summary: { text: 'Built the billing service in Go.', factIds: ['f-go'] },
      sections: [
        {
          roleId: 'r-now',
          bullets: [{ text: 'Built the billing service in Go.', factIds: ['f-go'] }],
        },
        { roleId: 'r-now', bullets: [{ text: 'Wrote the runbook.', factIds: ['f-a'] }] },
        {
          roleId: 'r-mid',
          bullets: [{ text: 'Built search in Go with Kubernetes.', factIds: ['f-mid'] }],
        },
        {
          roleId: 'r-elsewhere',
          bullets: [{ text: 'Built the billing service in Go.', factIds: ['f-go'] }],
        },
      ],
      skills: [' TypeScript ', 'typescript', '', 'Rust', 'Kubernetes'],
    },
    'all model bullets fail, fall back': {
      summary: null,
      sections: [
        { roleId: 'r-now', bullets: [{ text: 'Led everything in Go.', factIds: ['f-go'] }] },
      ],
      skills: [],
    },
    'no sections from the model': {
      summary: { text: 'Led it.', factIds: ['f-go'] },
      sections: [],
      skills: ['go'],
    },
  };
  for (const [label, draft] of Object.entries(drafts)) {
    const r = assembleTailoredResume(draft, sel, CTX);
    out.push(
      `${label}: dropped=${String(r.dropped)} fallbackRoles=${String(r.fallbackRoles)} factIds=${j(r.factIds)} ok=${String(r.report.ok)}`,
      `    doc ${j({ summary: r.doc.summary ?? null, sections: r.doc.sections.map((s) => ({ roleId: s.roleId, header: s.header, bullets: s.bullets.map((b) => b.factIds.join('+')) })), skills: r.doc.skills })}`,
    );
  }
  const onlyBad = [{ role: role('r-old'), facts: FACTS.filter((f) => f.id === 'f-inject') }];
  const r = assembleTailoredResume({ summary: null, sections: [], skills: [] }, onlyBad, CTX);
  // An instruction-shaped fact passes the claim check on its own text; selectFacts is what drops it.
  out.push(
    `instruction-shaped fact handed in directly: sections=${String(r.doc.sections.length)} fallbackRoles=${String(r.fallbackRoles)}`,
  );
  const banned = [
    {
      role: role('r-old'),
      facts: [{ id: 'f-banned', itemId: 'r-old', text: 'Drove synergy across the platform.' }],
    },
  ];
  const rb = assembleTailoredResume({ summary: null, sections: [], skills: [] }, banned, CTX);
  out.push(
    `role whose only fact fails the claim check is omitted: sections=${String(rb.doc.sections.length)} fallbackRoles=${String(rb.fallbackRoles)}`,
  );
  const unselected = assembleTailoredResume(
    { summary: null, sections: [], skills: [] },
    [{ role: role('r-now'), facts: [] }],
    CTX,
  );
  out.push(`selected role with no facts: sections=${String(unselected.doc.sections.length)}`);
  const many = [{ role: role('r-now'), facts: FACTS.filter((f) => f.itemId === 'r-now') }];
  const fb = assembleTailoredResume({ summary: null, sections: [], skills: [] }, many, CTX);
  out.push(
    `fallback keeps at most three: ${j(fb.doc.sections.map((s) => s.bullets.map((b) => b.factIds[0])))}`,
  );
  return out;
}

describe('provenance document validation oracle (T-816)', () => {
  it('matches the reviewed golden file', async () => {
    const out = [...validateSection(), ...assembleSection()];
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('__golden__/document-validate.txt');
  });
});
