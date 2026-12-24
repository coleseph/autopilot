import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('admin app size (T-818 AC 2)', () => {
  it('keeps app.ts under 400 lines, with the routes in their own modules', () => {
    const lines = readFileSync(new URL('./app.ts', import.meta.url), 'utf8').split('\n').length;
    expect(lines).toBeLessThan(400);
  });
});
