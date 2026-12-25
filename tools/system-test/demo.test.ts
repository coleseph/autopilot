import { describe, expect, it } from 'vitest';
import { DEMO_EMAILS, DEMO_POSTINGS, parseDemoArgs } from './demo.js';

describe('pnpm demo', () => {
  it('reads its two options and refuses anything else', () => {
    expect(parseDemoArgs([])).toEqual({ fresh: false, check: false });
    expect(parseDemoArgs(['--', '--new', '--check'])).toEqual({ fresh: true, check: true });
    expect(() => parseDemoArgs(['--prod'])).toThrow('unknown option --prod');
  });

  it('gives every made-up job its own id', () => {
    const ids = DEMO_POSTINGS.flatMap((p) => p.jobs.map((j) => j.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(DEMO_EMAILS.length).toBeGreaterThan(0);
  });
});
