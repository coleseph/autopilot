/**
 * T-991 AC 7: nobody is invited automatically. A code is made only by the named account's own
 * request on the console, and no message the product sends carries a code or an invite link.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.next', 'cdk.out', 'coverage', '.turbo', 'build']);

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) return files(path);
    return /\.(ts|tsx|js|mjs|cjs|py|sh)$/u.test(name) ? [path] : [];
  });
}

// `fixtures/` is left out: it holds made-up mail from employers, nothing the product sends.
const source = ['apps', 'packages', 'tools', 'infra']
  .flatMap(files)
  .filter((p) => !/\.test\.|\/__tests__\/|\/test\/|\/e2e\//u.test(p))
  .map((p) => ({ path: relative('.', p), text: readFileSync(join(ROOT, p), 'utf8') }));

const callers = (pattern: RegExp) => source.filter((f) => pattern.test(f.text)).map((f) => f.path);

describe('who can make an invitation (T-991)', () => {
  it('T-991 AC 7: only the console route calls the code creator', () => {
    expect(source.length).toBeGreaterThan(500);
    expect(callers(/\bcreateInvite\s*\(/u).sort()).toEqual([
      'apps/admin/src/routes/invites.ts',
      'packages/db/src/support-invites.ts',
    ]);
    expect(callers(/\bnewInviteCode\s*\(/u).sort()).toEqual([
      'apps/admin/src/routes/invites.ts',
      'packages/db/src/invites.ts',
    ]);
    // Past the functions: the database call and a plain insert.
    expect(callers(/staff_invite_create\s*\(|insert\(invites\)|INSERT INTO "?invites/iu)).toEqual([
      'packages/db/src/support-invites.ts',
    ]);
  });

  it('T-991 AC 7: no email, text or push template carries an invite code or link', () => {
    const templates = source.filter((f) =>
      /notif|email|mail|push|sms|template|message/iu.test(f.path),
    );
    expect(templates.length).toBeGreaterThan(10);
    expect(
      templates
        .filter((f) => /invite[ _-]?(code|link|url)|\/invite\b/iu.test(f.text))
        .map((f) => f.path),
    ).toEqual([]);
  });
});
