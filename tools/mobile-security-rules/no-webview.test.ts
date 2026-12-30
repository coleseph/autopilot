// T-920 AC 3: no code path of the phone app loads an employer page inside the app. A web view
// module, or expo-web-browser's in-app browser, is refused in every screen and in security/ too.
import { ESLint, Linter } from 'eslint';
import { fileURLToPath } from 'node:url';
import { parser } from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });
const CHECKED = ['no-console', 'no-restricted-imports', 'no-restricted-syntax'] as const;

/**
 * Lints planted source with the two rules exactly as the repository config resolves them for that
 * path. The planted file does not exist, so the typed rules (which need the TS project) stay out.
 */
async function lint(code: string, filePath: string): Promise<string[]> {
  const resolved = (await eslint.calculateConfigForFile(filePath)) as {
    rules: Record<string, Linter.RuleEntry>;
  };
  const rules = Object.fromEntries(CHECKED.map((r) => [r, resolved.rules[r] ?? 'off']));
  const config: Linter.Config[] = [
    { files: ['**/*.ts', '**/*.tsx'], languageOptions: { parser, sourceType: 'module' }, rules },
  ];
  return new Linter()
    .verify(code, config, { filename: filePath })
    .map((m) => `${m.ruleId ?? 'parse'}: ${m.message.slice(0, 50)}`);
}

const SCREEN = 'apps/mobile/src/app/planted.tsx';
const COPY_SHEET = 'apps/mobile/src/copy-sheet/planted.tsx';
const SECURITY = 'apps/mobile/src/security/planted.ts';

const WEB_VIEWS = [
  "import { WebView } from 'react-native-webview';",
  "import WebView from 'react-native-webview/lib/WebView';",
  "import { WebView } from '@react-native-community/react-native-webview';",
  "const W = await import('react-native-webview');",
  "const W = require('react-native-webview');",
  "import { openBrowserAsync } from 'expo-web-browser'; void openBrowserAsync('https://x.test');",
  "import * as B from 'expo-web-browser'; void B.openBrowserAsync('https://x.test');",
];

describe('no web view in the phone app (T-920)', () => {
  it.each(WEB_VIEWS)('T-920 AC 3: refuses %s', async (code) => {
    for (const path of [SCREEN, COPY_SHEET, SECURITY]) {
      const found = await lint(code, path);
      expect(found.length).toBeGreaterThan(0);
    }
  });

  it('T-920 AC 3: still allows the system browser and the auth session', async () => {
    const ok = [
      "import { Linking } from 'react-native'; void Linking.openURL('https://x.test');",
      "import { openAuthSessionAsync } from 'expo-web-browser'; void openAuthSessionAsync('https://x.test', 'app://');",
    ];
    for (const code of ok) expect(await lint(code, SCREEN)).toEqual([]);
  });
});
