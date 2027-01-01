/**
 * T-905 AC 1: no `*-view.ts` with display logic remains in apps/web/src except the web-only ones
 * listed here with a reason. A view file is either a re-export of what `@autopilot/app-client`
 * holds (imports, exports and comments only), or it is named below and says why a phone has no use
 * for it. A new view file that does neither fails this test.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('.', import.meta.url).pathname;

/** Path under apps/web/src to the reason a phone has no use for the logic in it. */
const WEB_ONLY: Readonly<Record<string, string>> = {
  'lib/send-approval-view.ts':
    'Reads a browser form (FormData) and the website’s own return addresses.',
  'lib/privacy-view.ts':
    'Address notices and step-up names read from the page address, and the export download host policy that reads the server process environment.',
  'lib/notifications-view.ts':
    'The browser Push API state (permission, service worker, Home Screen install); the phone has its own push flow.',
  'lib/experience-view.ts':
    'Carries a form’s field issues through a redirect address (?fe=...), which a phone has no use for.',
  'lib/keep-view.ts':
    'The offer belongs to the visitor cookie of this browser, which a phone never holds, and it reads a browser form.',
  'lib/experience-notes-view.ts':
    'The by-hand form’s state while a server action runs (useActionState), which a phone screen has no use for.',
  'lib/ai-consent-view.ts':
    'Reads the consent form’s fields and the website’s own return addresses; the words are shared.',
};

function viewFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) viewFiles(full, out);
    else if (/-view\.ts$/u.test(name)) out.push(relative(ROOT, full));
  }
  return out;
}

/** True when the file holds only imports, re-exports and comments. */
function onlyReExports(text: string): boolean {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
    .replace(/\bexport\s+(type\s+)?\{[^}]*\}\s+from\s+'[^']+';/gu, '')
    .replace(/\bexport\s+\*\s+from\s+'[^']+';/gu, '')
    .replace(/\bimport\s+(type\s+)?(\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s+'[^']+';/gu, '');
  return code.trim() === '';
}

describe('T-905 AC 1: web view files', () => {
  const files = viewFiles(ROOT);

  it('T-905 AC 1: finds the view files', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('T-905 AC 1: every view file is a re-export or is listed web-only with a reason', () => {
    const offenders = files.filter(
      (f) => !onlyReExports(readFileSync(join(ROOT, f), 'utf8')) && !(f in WEB_ONLY),
    );
    expect(offenders).toEqual([]);
  });

  it('T-905 AC 1: the web-only list names files that exist, and no re-export hides in it', () => {
    for (const [file, reason] of Object.entries(WEB_ONLY)) {
      expect(files, file).toContain(file);
      expect(reason.length, file).toBeGreaterThan(20);
      expect(onlyReExports(readFileSync(join(ROOT, file), 'utf8')), file).toBe(false);
    }
  });
});
