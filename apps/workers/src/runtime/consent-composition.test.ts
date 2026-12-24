/**
 * T-924 test 6: every composition root passes a real consent port. `createGateway`, `createEmbedder`
 * and the Transcribe adapters take a required `consent`, so leaving it out does not compile; this
 * test covers the rest: no production file builds one without naming the port, and the test doubles
 * never appear in production code (the boundaries rule `ai-consent-test-double-only-in-tests`
 * enforces the import side).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const isTest = (p: string) =>
  /\.test\.ts$/.test(p) || /(^|\/)__tests__\//.test(p) || /(^|\/)test-support\.ts$/.test(p);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.next' || name === 'fixtures')
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

const production = [...sources(join(REPO, 'apps')), ...sources(join(REPO, 'packages'))]
  .map((p) => relative(REPO, p))
  .filter((p) => !isTest(p));

/** The text of each call `name({ ... })`: from the opening brace to its matching close. */
function callBodies(text: string, name: string): string[] {
  const bodies: string[] = [];
  const re = new RegExp(`\\b${name}\\(\\{`, 'g');
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    const start = i;
    for (; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}' && (depth -= 1) === 0) break;
    }
    bodies.push(text.slice(start, i + 1));
  }
  return bodies;
}

const BUILDERS = [
  'createGateway',
  'createEmbedder',
  'createTranscribeAdapter',
  'createAwsTranscribeAdapter',
];
const DEFINERS = new Set([
  'packages/llm-gateway/src/gateway.ts',
  'packages/llm-gateway/src/embed.ts',
  'packages/speech/src/transcribe.ts',
]);

describe('AI consent composition (T-924 test 6)', () => {
  it('finds the production composition roots', () => {
    const users = production.filter((p) =>
      BUILDERS.some((b) => callBodies(readFileSync(join(REPO, p), 'utf8'), b).length > 0),
    );
    expect(users).toEqual(
      expect.arrayContaining([
        'apps/workers/src/runtime/boot-context.ts',
        'apps/workers/src/runtime/boot-general.ts',
      ]),
    );
  });

  it('every production call that builds a gateway, an embedder or a speech adapter names its consent port', () => {
    const missing: string[] = [];
    for (const p of production) {
      if (DEFINERS.has(p)) continue;
      const text = readFileSync(join(REPO, p), 'utf8');
      for (const b of BUILDERS)
        for (const body of callBodies(text, b))
          if (!/\bconsent\b/.test(body)) missing.push(`${p}: ${b}`);
    }
    expect(missing).toEqual([]);
  });

  it('the worker roots use the database port, never an allow-all', () => {
    const ctx = readFileSync(join(REPO, 'apps/workers/src/runtime/boot-context.ts'), 'utf8');
    expect(ctx).toMatch(/createDbConsent\(ctx\.data, \{ version: AI_CONSENT_VERSION \}\)/);
    const general = readFileSync(join(REPO, 'apps/workers/src/runtime/boot-general.ts'), 'utf8');
    expect(callBodies(general, 'createAwsTranscribeAdapter')[0]).toContain(
      'consent: buildConsent(ctx)',
    );
  });

  it('no production file names a test double', () => {
    const offenders = production.filter(
      (p) =>
        !p.startsWith('packages/llm-gateway/src/testing.ts') &&
        /\b(allowAllConsent|denyAllConsent|createMemoryConsent)\b/.test(
          readFileSync(join(REPO, p), 'utf8'),
        ),
    );
    expect(offenders).toEqual([]);
  });
});
