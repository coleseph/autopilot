/**
 * What ships (T-408 §8.2, S1; T-957 section 7): the built bundles hold one way to press Submit, the
 * send module's, and no other code that submits a form, listens to other extensions or web pages,
 * or runs dynamic code.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkStepBundle } from '@autopilot/ats-adapters/step-bundle-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const FORBIDDEN = [
  'requestSubmit',
  'submitForm',
  '.submit()',
  'new SubmitEvent',
  'onMessageExternal',
  'externally_connectable',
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

  it('T-754 D13: one injection, in the background, of a file into the isolated world', () => {
    for (const [name, text] of Object.entries(files)) {
      const sites = text.split('executeScript(').length - 1;
      expect(sites, name).toBe(name === 'background.js' ? 1 : 0);
    }
    const bg = files['background.js'] ?? '';
    const call = bg.slice(bg.indexOf('executeScript('), bg.indexOf('executeScript(') + 200);
    expect(call).toMatch(
      /^executeScript\(\{\s*target: \{ tabId\w*(: tabId\w*)?, frameIds: \[0\] \},\s*files: \[`\$\{kind\}\/\$\{script\}\.js`\],\s*world: "ISOLATED"/,
    );
    // The call takes files only: never a function, a string of code or the page's own world.
    expect(call.slice(0, call.indexOf('});'))).not.toMatch(/\bfunc\b|\bcode\b|\bargs\b/);
    expect(bg).not.toMatch(/world: "MAIN"|registerContentScripts|insertCSS/);
  });

  it('the panel and background never click or dispatch events on a page (T-732 part 3)', () => {
    for (const name of ['panel.js', 'background.js']) {
      const text = files[name] ?? '';
      expect(text, name).not.toMatch(/\.click\(\)|dispatchEvent\(/);
    }
  });

  it('T-957 AC 6: the press is in the content scripts, its message in the background, and nowhere else', () => {
    const count = (name: string, needle: string) => (files[name] ?? '').split(needle).length - 1;
    for (const [name, text] of Object.entries(files)) {
      const script = name.startsWith('content/');
      // The page reads it (its schema and its case), the background sends it once.
      const times = script ? 2 : name === 'background.js' ? 1 : 0;
      expect(count(name, '"send.click"'), name).toBe(times);
      if (script) expect(text, name).toContain('src/content/send-click.ts');
      else expect(text, name).not.toContain('src/content/send-click.ts');
    }
  });

  it('no content script reaches the submit step of the runner', () => {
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

/** T-754 AC 1: each built step and watch script keeps the limits of ADR-0040 (checkStepBundle). */
describe('built step and watch scripts (T-754 part 4)', () => {
  let dir = '';
  const scripts: Record<string, string> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ext-step-'));
    await buildExtension({
      target: 'test',
      apiOrigin: 'http://127.0.0.1:4000',
      appOrigin: 'http://127.0.0.1:3000',
      filesOrigin: 'http://127.0.0.1:4566',
      version: '0.1.0',
      outDir: dir,
    });
    for (const kind of ['step', 'watch'])
      for (const f of readdirSync(join(dir, kind)))
        scripts[`${kind}/${f}`] = readFileSync(join(dir, kind, f), 'utf8');
  }, 120_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("a test build ships the fixture's two scripts and nothing else", () => {
    expect(Object.keys(scripts).sort()).toEqual(['step/fixture.js', 'watch/fixture.js']);
  });

  it.each(['step/fixture.js', 'watch/fixture.js'])('%s keeps every limit', (name) => {
    const kind = name.startsWith('step/') ? 'step' : 'watch';
    expect(checkStepBundle(scripts[name] ?? '', kind)).toEqual([]);
  });

  it('they reach no content script, no form executor and no schema library', () => {
    for (const [name, text] of Object.entries(scripts)) {
      for (const needle of ['src/content/', 'ats-core/src/run/', 'node_modules/', 'zod'])
        expect(text.includes(needle), `${needle} in ${name}`).toBe(false);
      expect(text.length, name).toBeLessThan(120_000);
    }
  });

  it('the one listener the step script leaves reports a trusted press only (D17)', () => {
    const step = scripts['step/fixture.js'] ?? '';
    expect(step.match(/addEventListener\(/g)).toHaveLength(1);
    expect(step).toMatch(/if \(e\.isTrusted\) report\(\)/);
    expect(step).toContain('addEventListener("click", onPress, { capture: true, passive: true })');
  });
});
