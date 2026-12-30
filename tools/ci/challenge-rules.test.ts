/**
 * T-954 AC 4: the Semgrep rules that keep the runner from touching a bot check. Semgrep itself runs
 * the annotated fixtures in `pnpm ci:selftest`; this test pins what those rules must cover and
 * applies the same patterns to the tree, so it also fails where Semgrep is not installed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(root, p), 'utf8');

/** `ruleid:` annotations and the line that follows each. */
function flagged(fixture: string, rule: string): string[] {
  const lines = read(fixture).split('\n');
  return lines.flatMap((l, i) => (l.includes(`ruleid: ${rule}`) ? [lines[i + 1] ?? ''] : []));
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|js|mjs|cjs)$/u.test(e.name)) out.push(p);
  }
  return out;
}

describe('T-954 AC 4: Semgrep refuses token access and solver or stealth packages', () => {
  const yml = read('.semgrep/challenge-token.yml');
  const excluded = [...yml.matchAll(/^\s+- ((?:packages|fixtures|apps)\/\S+)$/gmu)].map(
    (m) => m[1],
  );

  it('the token rule flags the field names, the vendor scripts and their config', () => {
    const hits = flagged('.semgrep/challenge-token.ts', 'autopilot.challenge-token').join('\n');
    for (const needle of [
      'g-recaptcha-response',
      'h-captcha-response',
      'cf-turnstile-response',
      'grecaptcha.execute',
      'grecaptcha.enterprise',
      'hcaptcha.getResponse',
      'turnstile.reset',
      'window.grecaptcha',
      '___grecaptcha_cfg',
    ])
      expect(hits).toContain(needle);
  });

  it('only the detector, the snapshot, the fixture sites and their tests name a token field', () => {
    const re = /\b(?:g-recaptcha|h-captcha|cf-turnstile)-response\b/iu;
    const allowed = (p: string) =>
      excluded.some((x) => (x?.endsWith('/**') ? p.startsWith(x.slice(0, -2)) : p === x));
    const offenders = ['apps', 'packages', 'fixtures', 'tools']
      .flatMap(sources)
      .filter(
        (p) => !p.startsWith('tools/ci/fixtures/') && p !== 'tools/ci/challenge-rules.test.ts',
      )
      .filter((p) => re.test(read(p)) && !allowed(p));
    expect(offenders).toEqual([]);
    expect(excluded).toContain('packages/ats-core/src/dom/challenges.ts');
    expect(excluded.every((x) => x !== undefined && !x.startsWith('apps/'))).toBe(true);
  });

  it('banned-packages covers solvers, stealth, fingerprint and human-movement packages', () => {
    const src = read('.semgrep/banned-packages.yml');
    const pattern = /regex: (\^\(.*\)\$)$/mu.exec(src)?.[1];
    expect(pattern).toBeDefined();
    const banned = new RegExp(pattern ?? '^$', 'u');
    for (const name of [
      '2captcha',
      'capsolver-npm',
      'puppeteer-extra',
      'puppeteer-extra-plugin-stealth',
      'playwright-extra',
      '@extra/recaptcha',
      'nopecha',
      'recaptcha-captcha-solver',
      'playwright-stealth',
      'rebrowser-playwright',
      'patchright',
      'fingerprint-injector',
      'ghost-cursor',
      'undetected-chromedriver',
    ])
      expect(banned.test(name), name).toBe(true);
    for (const name of ['playwright', 'puppeteer', '@playwright/test', 'esbuild'])
      expect(banned.test(name), name).toBe(false);
    const manifests = ['apps', 'packages', 'fixtures', 'tools']
      .flatMap((d) =>
        readdirSync(join(root, d), { withFileTypes: true }).map((e) => `${d}/${e.name}`),
      )
      .map((d) => `${d}/package.json`)
      .filter((p) => {
        try {
          read(p);
          return true;
        } catch {
          return false;
        }
      });
    const deps = ['package.json', ...manifests].flatMap((p) => {
      const j = JSON.parse(read(p)) as Record<string, Record<string, string> | undefined>;
      return [j.dependencies, j.devDependencies, j.optionalDependencies].flatMap((d) =>
        Object.keys(d ?? {}),
      );
    });
    expect(deps.filter((d) => banned.test(d))).toEqual([]);
  });
});
