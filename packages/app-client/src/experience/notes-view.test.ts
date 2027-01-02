import type { ExperienceNote } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  confirmDefaults,
  isKind,
  isNoteLabel,
  keptUntil,
  KIND_HEADINGS,
  LABEL_KIND,
  NOTE_LABELS,
  noteFailureText,
  resumeFailureText,
} from './notes-view.js';

const NOTE: ExperienceNote = {
  id: '018f0000-0000-7000-8000-0000000000a1',
  label: 'part_time_job',
  status: 'ready',
  round: 1,
  question: null,
  errorCode: null,
  text: 'x',
  reading: {
    title: 'Barista',
    organisation: null,
    start: { date: '2025-06-01', precision: 'month' },
    end: 'present',
    facts: [{ ref: 0, text: 'I made coffee.', about: 'did' }],
  },
  expiresAt: '2026-12-20T09:05:00.000Z',
};

describe('notes view (T-741 D7)', () => {
  it('starts every label under the heading the design names', () => {
    expect(LABEL_KIND).toEqual({
      class_project: 'project',
      part_time_job: 'role',
      club: 'volunteer',
      volunteering: 'volunteer',
      other: 'project',
    });
    expect(NOTE_LABELS.map((l) => l.value).every(isNoteLabel)).toBe(true);
    expect(KIND_HEADINGS.map((h) => h.value).every(isKind)).toBe(true);
    expect(isNoteLabel('job')).toBe(false);
    expect(isKind('other')).toBe(false);
  });

  it('prefills the confirm card and leaves what was not said blank', () => {
    expect(confirmDefaults(NOTE)).toEqual({
      title: 'Barista',
      organisation: '',
      start: '2025-06',
      end: '',
      isCurrent: true,
      kind: 'role',
      lines: [{ ref: 0, text: 'I made coffee.' }],
    });
    expect(confirmDefaults({ ...NOTE, reading: null })).toMatchObject({
      title: '',
      lines: [],
      isCurrent: false,
    });
    expect(
      confirmDefaults({
        ...NOTE,
        reading: {
          title: null,
          organisation: null,
          start: null,
          end: { date: '2025-08-01', precision: 'month' },
          facts: [],
        },
      }),
    ).toMatchObject({ end: '2025-08', isCurrent: false });
  });

  it('words failures from the code first, then the reason, and never from API text', () => {
    expect(noteFailureText('write_by_hand', 'invalid')).toContain('by hand');
    expect(noteFailureText('nonsense', 'not_found')).toContain('gone');
    expect(noteFailureText(null, 'weird')).toContain('not available');
    expect(resumeFailureText('name_missing', 'limit_reached')).toContain('name');
    expect(resumeFailureText(null, 'weird')).toContain('could not make');
  });

  it('says how long a draft is kept, in UTC', () => {
    expect(keptUntil(NOTE.expiresAt)).toBe('Kept until Dec 20, 09:05 UTC');
  });
});
