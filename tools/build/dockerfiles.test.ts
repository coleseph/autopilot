/**
 * T-702 AC 5, static half: every service image is built the same hardened way. The built-image half
 * is tools/build/image-check.sh (the `images` workflow).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = fileURLToPath(new URL('../../deploy/images/', import.meta.url));
const APPS = ['admin', 'api', 'employer', 'web', 'workers'];

const read = (app: string): string => readFileSync(`${DIR}${app}.Dockerfile`, 'utf8');
const lines = (app: string): string[] =>
  read(app)
    .replaceAll('\\\n', ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));

describe('service Dockerfiles (T-702)', () => {
  it('there is one Dockerfile per service and nothing else', () => {
    expect(readdirSync(DIR).sort()).toEqual(
      [...APPS, 'runner'].sort().map((a) => `${a}.Dockerfile`),
    );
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

  // T-965 part 5: the employer app is a Next app like web, built the same way.
  it.each(['web', 'employer'])(
    '%s: keeps string eval on, because Next fails at start-up without it (design 3.1)',
    (app) => {
      expect(lines(app).join('\n')).not.toMatch(/NODE_OPTIONS/u);
      expect(read(app)).toContain('EvalError');
    },
  );

  it.each(['web', 'employer'])('%s: standalone output, never an e2e build', (app) => {
    const text = read(app);
    expect(text).toContain('NEXT_OUTPUT=standalone');
    expect(text).not.toContain('AUTOPILOT_E2E_BUILD=1');
  });
});

describe('runner Dockerfile (CO-17, TM-RUN-02)', () => {
  const l = lines('runner');
  const text = read('runner');
  const finalStage = l.slice(l.findLastIndex((x) => x.startsWith('FROM ')));

  it('pins both base images by digest and flattens onto scratch', () => {
    const froms = l.filter((x) => x.startsWith('FROM '));
    expect(froms).toHaveLength(3);
    for (const f of froms.slice(0, 2)) expect(f).toMatch(/^FROM \S+@sha256:[0-9a-f]{64} AS \w+$/u);
    expect(froms[2]).toBe('FROM scratch');
    expect(finalStage.filter((x) => x.startsWith('COPY '))).toEqual([
      'COPY --from=runtime --chown=0:0 / /',
    ]);
  });

  it('runs as 65532 with an exec-form ENTRYPOINT (there is no shell) and a prod build', () => {
    expect(finalStage).toContain('USER 65532:65532');
    expect(l.filter((x) => x.startsWith('CMD '))).toHaveLength(0);
    expect(finalStage.filter((x) => x.startsWith('ENTRYPOINT '))).toEqual([
      'ENTRYPOINT ["/usr/local/bin/node", "/app/main.js"]',
    ]);
    expect(text).toContain('ARG BUILD_TARGET=prod');
  });

  it('removes every shell, the package tools and setuid bits before flattening', () => {
    const run = l.filter((x) => x.startsWith('RUN ')).join('\n');
    for (const bin of ['sh', 'dash', 'bash', 'rbash', 'perl', 'apt-get', 'dpkg', 'su', 'awk'])
      expect(run).toContain(`/usr/bin/${bin} `);
    expect(run).toContain('-perm /6000 -exec chmod a-s');
  });

  it('applies the base OS security updates before installing the browser dependencies', () => {
    const run = l.filter((x) => x.startsWith('RUN ')).join('\n');
    expect(run).toMatch(
      /apt-get -y --no-install-recommends upgrade[\s\S]*install-deps chromium-headless-shell/,
    );
  });

  it('downloads nothing itself and takes no secret build args', () => {
    expect(text).not.toMatch(/\bADD\b/u);
    expect(text).not.toMatch(/curl|wget/u);
    for (const arg of l.filter((x) => x.startsWith('ARG ')))
      expect(arg).toMatch(/^ARG (BUILD_TARGET|GIT_SHA)(=\S+)?$/u);
  });

  it('labels the Chromium revision the pinned Playwright installs, so a bump cannot drift', () => {
    const req = createRequire(new URL('../../apps/runner/package.json', import.meta.url));
    const core = createRequire(req.resolve('playwright'));
    const pkg = core.resolve('playwright-core/package.json');
    const browsers = JSON.parse(
      readFileSync(pkg.replace(/package\.json$/u, 'browsers.json'), 'utf8'),
    ) as { browsers: { name: string; revision: string }[] };
    const shell = browsers.browsers.find((b) => b.name === 'chromium-headless-shell');
    expect(shell).toBeDefined();
    expect(text).toContain(`autopilot.chromium.revision="${shell?.revision ?? ''}"`);
    expect(text).toContain('install chromium-headless-shell');
  });

  it('documents why string eval stays on and why Chromium runs without its own sandbox', () => {
    expect(lines('runner').join('\n')).not.toContain('--disallow-code-generation-from-strings');
    expect(text).toContain('Playwright');
    expect(text).toContain('chromiumSandbox false');
  });
});
