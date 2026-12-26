/**
 * Copy sheet scenarios (T-920): a Manual-lane application with one row of each kind, and one that is
 * not in the Manual lane. The sheet never holds the hidden row's value; the field call returns it,
 * as the API does behind a step-up (the fake API does not model step-up, so no flow reads it).
 */
import type { CopySheetView } from '@autopilot/contracts';
import { fail, defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

function sheet(): CopySheetView {
  const s = seeded(21);
  const applicationId = s.id();
  return {
    applicationId,
    title: 'Backend Engineer',
    company: 'Example Payments',
    postingUrl: 'https://boards.greenhouse.io/example/jobs/1',
    rows: [
      { kind: 'text', fieldId: s.id(), label: 'Full name', value: 'Sam Rivera' },
      { kind: 'text', fieldId: s.id(), label: 'Email', value: 'sam.rivera@example.test' },
      { kind: 'hidden', fieldId: s.id(), label: 'Veteran status', intentKey: 'veteran_status' },
      { kind: 'file', fieldId: s.id(), label: 'Resume', name: 'resume.pdf' },
      { kind: 'text', fieldId: s.id(), label: 'Why us?', value: 'I like payment systems.' },
      { kind: 'needs_you', fieldId: s.id(), label: 'Salary expectation' },
    ],
  };
}

export const copySheetBasic = defineScenario({
  name: 'copysheet.basic',
  state: () => ({ sheet: sheet() }),
  handlers: {
    'applications.copySheet': (_req, state) => state.sheet,
    'applications.copySheetField': (req, state) =>
      state.sheet.rows.some((r) => r.kind === 'hidden' && r.fieldId === req.params.fieldId)
        ? { fieldId: req.params.fieldId, value: 'I am not a protected veteran' }
        : fail('not_found'),
  },
});

export const copySheetNotManual = defineScenario({
  name: 'copysheet.not_manual',
  state: () => ({}),
  handlers: { 'applications.copySheet': fail('conflict') },
});

export const COPY_SHEET_SCENARIOS = [copySheetBasic, copySheetNotManual] as const;
