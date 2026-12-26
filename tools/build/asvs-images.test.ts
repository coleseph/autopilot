/**
 * T-510: evidence for ASVS V13.4.1 and V15.2.3 (T-006/T-702). No image carries source-control
 * metadata, tests or sources: the build context leaves them out, and the runtime stage of every
 * Dockerfile copies only build outputs, the RDS CA bundle and the health check.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIR = `${ROOT}deploy/images/`;
const dockerfiles = readdirSync(DIR).filter((f) => f.endsWith('.Dockerfile'));

/**
 * The instructions after the last FROM (the runtime stage), continuation lines joined. A final
 * `FROM scratch` that only flattens a named stage (`COPY --from=<stage> / /`, the runner image)
 * is checked through that stage, which is where the files come from.
 */
function runtimeStage(file: string): string[] {
  const lines = readFileSync(`${DIR}${file}`, 'utf8')
    .replaceAll('\\\n', ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  const froms = lines.flatMap((l, i) => (l.startsWith('FROM ') ? [i] : []));
  const stage = (n: number): string[] => lines.slice((froms[n] ?? 0) + 1, froms[n + 1]);
  const last = stage(froms.length - 1);
  const flatten = /^COPY --from=(\w+) --chown=0:0 \/ \/$/u;
  const copies = last.filter((l) => l.startsWith('COPY '));
  const only = copies.length === 1 ? flatten.exec(copies[0] ?? '') : null;
  if (lines[froms.at(-1) ?? 0] !== 'FROM scratch' || only === null) return last;
  const named = froms.findIndex((i) => (lines[i] ?? '').endsWith(` AS ${only[1] ?? ''}`));
  expect(named, `${file}: flattened stage ${only[1] ?? ''}`).toBeGreaterThanOrEqual(0);
  return stage(named);
}

const ALLOWED_COPY_SOURCES = [
  /^\/src\/apps\/[a-z]+\/dist\/$/u,
  /^\/src\/apps\/[a-z]+\/public\/$/u,
  /^\/src\/apps\/(web|employer)\/\.next\/standalone\/$/u,
  /^\/src\/apps\/(web|employer)\/\.next\/static$/u,
  /^deploy\/certs\/rds-global-bundle\.pem$/u,
  /^tools\/build\/healthcheck\.mjs$/u,
  // The runner (CO-17): the node binary of the pinned build image, and the bundle plus Playwright.
  /^\/usr\/local\/bin\/node$/u,
  /^\/out\/app\/$/u,
];

describe('T-510 ASVS image contents', () => {
  it('T-510: test for ASVS V13.4.1 the build context leaves out .git, CI config, docs and tests', () => {
    const ignore = readFileSync(`${ROOT}.dockerignore`, 'utf8')
      .split('\n')
      .map((l) => l.trim());
    for (const p of ['.git', '.github', 'docs', '**/*.test.ts', '**/*.test.tsx', '**/e2e'])
      expect(ignore, p).toContain(p);
  });

  it('T-510: test for ASVS V15.2.3 each runtime stage copies only build outputs, never the source tree', () => {
    expect(dockerfiles.length).toBeGreaterThanOrEqual(4);
    for (const f of dockerfiles) {
      const copies = runtimeStage(f).filter((l) => l.startsWith('COPY '));
      expect(copies.length, f).toBeGreaterThan(0);
      for (const c of copies) {
        const parts = c.split(/\s+/u).filter((p) => !p.startsWith('--'));
        const sources = parts.slice(1, -1);
        for (const s of sources)
          expect(
            ALLOWED_COPY_SOURCES.some((re) => re.test(s)),
            `${f}: ${c}`,
          ).toBe(true);
      }
    }
  });
  it('T-510: test for ASVS V12.3.2 no shipped source turns certificate validation off', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) return [];
        if (statSync(p).isDirectory()) return walk(p);
        return /\.(ts|tsx|mjs|js)$/u.test(n) && !n.includes('.test.') ? [p] : [];
      });
    const files = ['apps', 'packages'].flatMap((d) => walk(join(ROOT, d)));
    expect(files.length).toBeGreaterThan(200);
    const off = files.filter((f) =>
      /rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity:\s*\(\)/u.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(off.map((f) => relative(ROOT, f))).toEqual([]);
  });
});
