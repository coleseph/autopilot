/**
 * What ships (T-408 §8.2, AC 1, S1): the built background and content bundles contain no code
 * that submits a form or listens to other extensions or web pages, and no dynamic code.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const FORBIDDEN = [
  'requestSubmit',
  'submitForm',
  '.submit()',
  'new SubmitEvent',
  'onMessageExternal',
  'externally_connectable',
  'executeScript',
  'eval(',
  'new Function(',
  'localStorage',
  'indexedDB',
];

describe('built bundles (T-408 §8)', () => {
  let dir = '';
  const files: Record<string, string> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ext-bundle-'));
    await buildExtension({
      target: 'prod',
      apiOrigin: 'https://api.autopilot.example',
      appOrigin: 'https://app.autopilot.example',
      filesOrigin: 'https://files.autopilot.example',
      version: '1.0.0',
      outDir: dir,
    });
    for (const f of ['background.js', 'panel.js', 'sidepanel.html'])
      files[f] = readFileSync(join(dir, f), 'utf8');
    for (const f of readdirSync(join(dir, 'content')))
      files[`content/${f}`] = readFileSync(join(dir, 'content', f), 'utf8');
  }, 120_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('builds the background, the side panel and one content script per adapter', () => {
    expect(Object.keys(files).sort()).toEqual([
      'background.js',
      'content/ashby.js',
      'content/greenhouse.js',
      'content/lever.js',
      'panel.js',
      'sidepanel.html',
    ]);
    expect(readdirSync(dir).sort()).toContain('sidepanel.css');
  });

  it('the side panel loads its script from a file and never renders HTML from data', () => {
    const html = files['sidepanel.html'] ?? '';
    // Exactly one script element, and it is the panel bundle loaded from a file.
    expect(html.match(/<script\b[^>]*>/gi)).toEqual(['<script type="module" src="panel.js">']);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(files['panel.js']).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it.each(FORBIDDEN)('no bundle contains %j', (needle) => {
    for (const [name, text] of Object.entries(files)) {
      expect(text.includes(needle), `${needle} in ${name}`).toBe(false);
    }
  });

  it('the panel and background never click or dispatch events on a page (T-732 part 3)', () => {
    for (const name of ['panel.js', 'background.js']) {
      const text = files[name] ?? '';
      expect(text, name).not.toMatch(/\.click\(\)|dispatchEvent\(/);
    }
  });

  it('no content script reaches the shared submit step', () => {
    for (const [name, text] of Object.entries(files)) {
      expect(text.includes('ats-core/src/run/submit.ts'), name).toBe(false);
    }
  });

  it('the test-only message hook is not in a prod build (T-726)', () => {
    // esbuild keeps a constant-false branch unminified; it is dead code, so the hook can never run.
    for (const [name, text] of Object.entries(files)) {
      const at = text.indexOf('__autopilotTest');
      if (at === -1) continue;
      expect(name).toBe('background.js');
      expect(text.slice(Math.max(0, at - 60), at)).toMatch(/if \(false\) \{\s*globalThis\.$/);
      expect(text.split('__autopilotTest')).toHaveLength(2);
    }
  });

  it('the prod build target and origins are fixed at build time', () => {
    expect(files['background.js']).toContain('"https://api.autopilot.example"');
    expect(files['background.js']).not.toContain('__AUTOPILOT_BUILD_TARGET__');
  });
});
