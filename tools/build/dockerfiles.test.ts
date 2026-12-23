/**
 * T-702 AC 5, static half: every service image is built the same hardened way. The built-image half
 * is tools/build/image-check.sh (the `images` workflow).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = fileURLToPath(new URL('../../deploy/images/', import.meta.url));
const APPS = ['admin', 'api', 'web', 'workers'];

const read = (app: string): string => readFileSync(`${DIR}${app}.Dockerfile`, 'utf8');
const lines = (app: string): string[] =>
  read(app)
    .replaceAll('\\\n', ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));

describe('service Dockerfiles (T-702)', () => {
  it('there is one Dockerfile per service and nothing else', () => {
    expect(readdirSync(DIR).sort()).toEqual(APPS.map((a) => `${a}.Dockerfile`));
  });

  it.each(APPS)('%s: every base image is pinned by digest, none by tag alone', (app) => {
    const froms = lines(app).filter((l) => l.startsWith('FROM '));
    expect(froms).toHaveLength(2);
    for (const f of froms) expect(f).toMatch(/^FROM \S+@sha256:[0-9a-f]{64}( AS \w+)?$/u);
    expect(froms[1]).toContain('gcr.io/distroless/nodejs22-debian12:nonroot@');
  });

  it.each(APPS)('%s: runs as 65532, starts with an exec-form CMD, owns files as root', (app) => {
    const l = lines(app);
    expect(l).toContain('USER 65532:65532');
    expect(l.filter((x) => x.startsWith('CMD '))).toHaveLength(1);
    expect(l.find((x) => x.startsWith('CMD '))).toMatch(/^CMD \["[^"]+"\]$/u);
    const finalStage = l.slice(l.findLastIndex((x) => x.startsWith('FROM ')));
    for (const copy of finalStage.filter((x) => x.startsWith('COPY ')))
      expect(copy).toContain('--chown=0:0');
  });

  it.each(APPS)('%s: no secrets or downloads in the image', (app) => {
    const text = read(app);
    expect(text).not.toMatch(/\bADD\b/u);
    expect(text).not.toMatch(/curl|wget/u);
    for (const arg of lines(app).filter((x) => x.startsWith('ARG ')))
      expect(arg).toMatch(/^ARG (BUILD_TARGET|GIT_SHA)(=\S+)?$/u);
  });

  it.each(['admin', 'api', 'workers'])('%s: prod build target', (app) => {
    expect(read(app)).toContain('ARG BUILD_TARGET=prod');
  });

  it.each(['admin', 'api', 'workers'])('%s: ships the RDS CA bundle at the default path', (app) => {
    expect(lines(app)).toContain(
      'COPY --chown=0:0 deploy/certs/rds-global-bundle.pem /app/certs/rds-global-bundle.pem',
    );
  });

  it.each(['admin', 'api', 'workers'])('%s: no string eval at runtime', (app) => {
    expect(read(app)).toContain('--disallow-code-generation-from-strings');
  });

  it('web: keeps string eval on, because Next fails at start-up without it (design 3.1)', () => {
    const text = read('web');
    expect(lines('web').join('\n')).not.toMatch(/NODE_OPTIONS/u);
    expect(text).toContain('EvalError');
  });

  it('web: standalone output, never an e2e build', () => {
    const text = read('web');
    expect(text).toContain('NEXT_OUTPUT=standalone');
    expect(text).not.toContain('AUTOPILOT_E2E_BUILD=1');
  });
});
