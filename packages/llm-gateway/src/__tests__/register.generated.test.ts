import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REGISTER_HASH } from '../register.generated.js';

const script = fileURLToPath(new URL('../../scripts/gen_register.py', import.meta.url));

describe('register.generated.ts', () => {
  it('matches the classification register (regenerate with scripts/gen_register.py)', () => {
    const hash = execFileSync('python3', ['-I', script, '--hash'], { encoding: 'utf8' }).trim();
    expect(REGISTER_HASH).toBe(hash);
  });
});
