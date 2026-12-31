import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('app-client coverage floor (T-905 AC 3)', () => {
  it('holds package branch coverage at 90% or more', () => {
    const floors = JSON.parse(
      readFileSync(new URL('./coverage-floors.json', import.meta.url), 'utf8'),
    ) as { packages: Record<string, { branches: number }> };
    expect(floors.packages['packages/app-client']?.branches).toBeGreaterThanOrEqual(90);
  });
});
