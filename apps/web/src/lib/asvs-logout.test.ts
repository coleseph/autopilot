/**
 * T-510: evidence for ASVS V7.4.4 (T-103/T-110). Every page that needs a session sits under the
 * `(app)` layout, which guards it and wraps it in the shell, and the shell puts Sign out in the
 * account menu on both the wide (sidebar) and narrow (top bar and drawer) layouts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appDir = fileURLToPath(new URL('../app', import.meta.url));
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/u.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

describe('T-510 ASVS logout evidence', () => {
  it('T-510: test for ASVS V7.4.4 every signed-in page has Sign out in the shell, on wide and narrow layouts', () => {
    const layout = read('../app/(app)/layout.tsx');
    expect(layout).toMatch(/await requireSession\(\)/u);
    expect(layout).toMatch(/<Shell\b/u);

    const shell = read('../components/shell.tsx');
    const actions = /function AccountActions\(\) \{[\s\S]*?\n\}/u.exec(shell)?.[0] ?? '';
    expect(actions).toContain('<SignOutButton />');
    // Sidebar menu, drawer and top-bar menu each carry the account actions.
    expect(shell.match(/<AccountActions \/>/gu)?.length).toBe(3);

    // (plain) is the same layout without the loading screen (T-869).
    expect(read('../app/(plain)/layout.tsx')).toContain(
      "export { default } from '../(app)/layout.js';",
    );

    // No page outside (app) reads the session: they are public (login, auth callback, opt-out,
    // published sites, health), so none of them can be a signed-in page without Sign out. The one
    // exception is the phone hand-off (T-902): its actions read the session, and both of its cards
    // carry Sign out.
    const outside = sources(appDir).filter(
      (f) => !['(app)', '(plain)'].includes(relative(appDir, f).split(sep)[0] ?? ''),
    );
    expect(outside.length).toBeGreaterThan(0);
    const reading = outside.filter((f) =>
      /\b(requireSession|getSession)\b/u.test(readFileSync(f, 'utf8')),
    );
    expect(reading.map((f) => relative(appDir, f))).toEqual([join('m', 'actions.ts')]);
    const handoff = read('../app/m/handoff-client.tsx');
    for (const card of ['PairCard', 'StepUpCard']) {
      const body =
        new RegExp(`function ${card}\\([\\s\\S]*?\\n\\}\\n`, 'u').exec(handoff)?.[0] ?? '';
      expect(body, card).toContain('<SignOutButton />');
    }
  });
});
