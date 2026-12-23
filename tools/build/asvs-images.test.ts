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

/** The instructions after the last FROM (the runtime stage), continuation lines joined. */
function runtimeStage(file: string): string[] {
  const lines = readFileSync(`${DIR}${file}`, 'utf8')
    .replaceAll('\\\n', ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  const last = lines.map((l) => l.startsWith('FROM ')).lastIndexOf(true);
  return lines.slice(last + 1);
}

const ALLOWED_COPY_SOURCES = [
  /^\/src\/apps\/[a-z]+\/dist\/$/u,
  /^\/src\/apps\/[a-z]+\/public\/$/u,
  /^\/src\/apps\/web\/\.next\/standalone\/$/u,
  /^\/src\/apps\/web\/\.next\/static$/u,
  /^deploy\/certs\/rds-global-bundle\.pem$/u,
  /^tools\/build\/healthcheck\.mjs$/u,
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
