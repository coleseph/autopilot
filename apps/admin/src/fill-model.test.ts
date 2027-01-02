/**
 * The fill part of the /terms page (T-754 part 2): which confirmations an entry shows, and that the
 * page has no control that changes a switch. The register is empty today, so an entry made here
 * stands in for one; it names the vendor's own host and no employer.
 */
import type { FillTermsEntry } from '@autopilot/contracts';
import { FILL_TERMS_REGISTER, fillEntryContentHash } from '@autopilot/core';
import type { FillSwitchRow, TermsConfirmationRow } from '@autopilot/db/support';
import { describe, expect, it } from 'vitest';
import { fillEntryRows, findFillEntry } from './fill-model.js';
import { fillSection } from './routes/fill-view.js';

const ENTRY: FillTermsEntry = {
  system: 'workable',
  verdict: 'fill_allowed',
  termsUrl: 'https://www.workable.com/terms',
  readOn: '2027-01-01',
  readBy: 'counsel',
  rereadBy: '2027-07-01',
  needs: 'owner',
};
const HASH = fillEntryContentHash(ENTRY);
const row = (over: Partial<TermsConfirmationRow>): TermsConfirmationRow => ({
  id: '00000000-0000-4000-8000-000000000001',
  system: 'workable',
  employer: null,
  entryHash: HASH,
  registerVersion: 'fill-terms-v1',
  capacity: 'owner',
  confirmedBy: '00000000-0000-4000-8000-000000000002',
  confirmedByEmail: 'owner@corp.test',
  evidence: 'Read the terms.',
  createdAt: new Date('2027-01-01T00:00:00Z'),
  withdrawnAt: null,
  ...over,
});
const SWITCH: FillSwitchRow = {
  system: 'workable',
  audience: 'nobody',
  closedReason: null,
  closedAt: null,
  changedAt: new Date('2027-01-01T00:00:00Z'),
  changedBy: 'migration',
  pilotPassed: false,
};
const text = (entries: ReturnType<typeof fillEntryRows>, switches: FillSwitchRow[]) =>
  fillSection(entries, switches, 'csrf-token').value;

describe('fill entries on the terms page (T-754 part 2)', () => {
  it('the deployed fill register is empty, so no system has an entry to confirm', () => {
    expect(FILL_TERMS_REGISTER).toEqual([]);
    expect(findFillEntry('workable')).toBeUndefined();
    expect(fillEntryRows([row({})])).toEqual([]);
  });

  it('T-754 AC 6: an entry shows only confirmations of its exact hash, its system and no employer', () => {
    const rows = fillEntryRows(
      [
        row({}),
        row({ id: 'other-hash', entryHash: 'b'.repeat(64) }),
        row({ id: 'other-system', system: 'greenhouse' }),
        row({ id: 'employer', employer: 'acme' }),
      ],
      [ENTRY],
    );
    expect(rows[0]?.confirmations.map((c) => c.id)).toEqual([
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(rows[0]?.confirmed).toBe(true);
    expect(findFillEntry('workable', [ENTRY])).toBe(ENTRY);
    expect(findFillEntry('icims', [ENTRY])).toBeUndefined();
  });

  it('a withdrawn confirmation no longer counts, and the form to confirm comes back', () => {
    const rows = fillEntryRows([row({ withdrawnAt: new Date('2027-01-02T00:00:00Z') })], [ENTRY]);
    expect(rows[0]?.confirmed).toBe(false);
    const page = text(rows, [SWITCH]);
    expect(page).toContain('withdrawn');
    expect(page).toContain('fill-terms-confirm');
    expect(page).toContain(`data-hash="${HASH}"`);
  });

  it('a confirmed entry shows who confirmed it and a way to withdraw, and no second form', () => {
    const page = text(fillEntryRows([row({})], [ENTRY]), [SWITCH]);
    expect(page).toContain('owner@corp.test');
    expect(page).toContain('action="/terms/withdraw"');
    expect(page).not.toContain('class="fill-terms-form"');
  });

  it('an entry whose verdict does not allow filling offers nothing to confirm', () => {
    const entry: FillTermsEntry = { ...ENTRY, verdict: 'fill_barred' };
    expect(text(fillEntryRows([], [entry]), [SWITCH])).not.toContain('fill-terms-confirm');
  });

  it('T-754 AC 6: the switches are shown and the section holds no control that changes one', () => {
    const closed: FillSwitchRow = {
      ...SWITCH,
      system: 'icims',
      closedReason: 'block_page',
      closedAt: new Date('2027-01-03T00:00:00Z'),
      pilotPassed: true,
    };
    const page = text([], [SWITCH, closed]);
    expect(page).toContain('<td>workable</td>');
    expect(page).toContain('<b>nobody</b>');
    expect(page).toContain('block_page on 2027-01-03');
    expect(page).toContain('No entry yet.');
    expect(page).not.toMatch(/<(form|button|input|select|textarea)\b/u);
  });
});
