/**
 * T-956 part 4c: the terms verdict for many jobs in one read (`loadTermsReader`). Anything that
 * fails, the read or a single verdict, makes the job one click and never Auto.
 */
import type { Tx } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { loadTermsReader } from './send-terms.js';

const AT = new Date('2026-12-31T00:00:00Z');
const tx = (execute: () => Promise<{ rows: unknown[] }>) => ({ execute }) as unknown as Tx;

describe('loadTermsReader (T-956 part 4c)', () => {
  it('reads the confirmations once and answers for every job from them', async () => {
    let reads = 0;
    const reader = await loadTermsReader(
      tx(() => {
        reads += 1;
        return Promise.resolve({ rows: [] });
      }),
      AT,
    );
    // Nobody confirmed anything: no hiring system is Auto, with or without a board.
    for (const system of ['greenhouse', 'lever', 'ashby']) {
      expect(reader({ system, boardSlug: 'acme' })).toBe('one_click');
      expect(reader({ system, boardSlug: null })).toBe('one_click');
      // A slug that cannot be an employer key is read as no employer, not passed on.
      expect(reader({ system, boardSlug: 'Not A Key!' })).toBe('one_click');
    }
    expect(reads).toBe(1);
  });

  it('a job written in the app follows the terms its employer accepted (T-969 condition 15)', async () => {
    const reader = await loadTermsReader(
      tx(() => Promise.resolve({ rows: [] })),
      AT,
    );
    const job = { system: 'autopilot', boardSlug: null };
    const at = (employerTermsVersion: number | null) => reader({ ...job, employerTermsVersion });
    expect([at(1), at(0), at(null), reader(job)]).toEqual([
      'auto_allowed',
      'one_click',
      'one_click',
      'one_click',
    ]);
  });

  it('a read that fails makes every job one click', async () => {
    const reader = await loadTermsReader(
      tx(() => Promise.reject(new Error('database gone'))),
      AT,
    );
    expect(reader({ system: 'greenhouse', boardSlug: 'acme' })).toBe('one_click');
  });

  it('a single verdict that throws is one click, and the next job is still answered', async () => {
    const reader = await loadTermsReader(
      tx(() => Promise.resolve({ rows: [] })),
      AT,
    );
    const broken = {
      get system(): string {
        throw new Error('bad row');
      },
      boardSlug: null,
    };
    expect(reader(broken)).toBe('one_click');
    expect(reader({ system: 'lever', boardSlug: null })).toBe('one_click');
  });
});
