import { describe, expect, it } from 'vitest';
import {
  REVEAL_CLEAR_MS,
  UUID,
  safePostingUrl,
  summary,
  type SheetRow,
} from './copy-sheet-view.js';

const id = '0190f000-0000-7000-8000-0000000000b1';

describe('copy sheet view (T-732)', () => {
  it('counts what can be copied and what still needs an answer', () => {
    const rows: SheetRow[] = [
      { kind: 'text', fieldId: id, label: 'Email', value: 'a@example.test' },
      { kind: 'hidden', fieldId: id, label: 'Gender', intentKey: 'eeo_gender' },
      { kind: 'needs_you', fieldId: id, label: 'Why us?' },
    ];
    expect(summary(rows)).toBe('2 answers are ready to copy. 1 still need your answer.');
    expect(summary(rows.slice(0, 2))).toBe('2 answers are ready to copy.');
  });

  it('offers only http(s) posting links', () => {
    expect(safePostingUrl('https://jobs.example.test/1')).toBe('https://jobs.example.test/1');
    expect(safePostingUrl('javascript:alert(1)')).toBeNull();
    expect(safePostingUrl('data:text/html,x')).toBeNull();
    expect(safePostingUrl('not a url')).toBeNull();
    expect(safePostingUrl(null)).toBeNull();
  });

  it('clears a shown value after two minutes and only accepts uuid ids in paths', () => {
    expect(REVEAL_CLEAR_MS).toBe(120_000);
    expect(UUID.test(id)).toBe(true);
    expect(UUID.test('../../v1/self-id')).toBe(false);
  });
});
