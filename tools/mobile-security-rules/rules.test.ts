// T-911 section 5 (AC 4): a screen of the phone app cannot import a storage, clipboard,
// screen-capture, biometric or device-key module, the self-ID and answers screens cannot use a
// bare TextInput, and nothing prints to the console. Each rule fires on planted source, and the
// repository's ESLint config applies them where the design says.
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
const SELF_ID = 'apps/mobile/src/app/(app)/self-id/planted.tsx';
const ANSWERS = 'apps/mobile/src/app/(app)/answers/planted.tsx';
const ANSWERS_SCREENS = 'apps/mobile/src/answers/planted.tsx';
const ANSWERS_ROUTE = 'apps/mobile/src/app/(tabs)/more/answers/planted.tsx';
const OVERRIDE_ROW = 'apps/mobile/src/profiles/override-row.tsx';
const OVERRIDE_ROUTE = 'apps/mobile/src/app/(tabs)/more/profiles/[profileId]/answers.tsx';
const SECURITY = 'apps/mobile/src/security/planted.ts';

const GUARDED = [
  "import * as S from 'expo-secure-store';",
  "import * as C from 'expo-clipboard';",
  "import { File } from 'expo-file-system';",
  "import * as D from 'expo-document-picker';",
  "import * as Q from 'expo-sqlite';",
  "import A from '@react-native-async-storage/async-storage';",
  "import { MMKV } from 'react-native-mmkv';",
  "import * as P from 'expo-screen-capture';",
  "import * as L from 'expo-local-authentication';",
  "import { sign } from 'device-key';",
  "import { sign } from '../../modules/device-key';",
];

const used = (code: string) =>
  `${code}\nexport const used = [${code.match(/(?:\* as |import |\{ )(\w+)/u)?.[1] ?? ''}];\n`;

describe('T-911 section 5: phone storage and clipboard lint rule', () => {
  it.each(GUARDED)('refuses %s in a screen', async (code) => {
    const messages = await lint(used(code), SCREEN);
    expect(messages.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });

  it.each(GUARDED)('allows %s inside src/security', async (code) => {
    expect(await lint(used(code), SECURITY)).toEqual([]);
  });

  it.each([
    "export const s = import('expo-secure-store');",
    "export const c = import('expo-clipboard');",
    "export const a = import('@react-native-async-storage/async-storage');",
    "export const f = require('expo-file-system');",
    "export const d = import('expo-document-picker');",
    "export const k = require('../../modules/device-key');",
    "export const n = require('expo-file-system/next');",
  ])('refuses the dynamic form %s in a screen', async (code) => {
    expect((await lint(code, SCREEN)).some((m) => m.startsWith('no-restricted-syntax'))).toBe(true);
    expect(await lint(code, SECURITY)).toEqual([]);
  });

  it('allows a dynamic import or require of anything else', async () => {
    const code = "export const a = require('./icon.png');\nexport const b = import('./lazy');\n";
    expect(await lint(code, SCREEN)).toEqual([]);
  });

  it('refuses console in the app, security included', async () => {
    for (const file of [SCREEN, SECURITY, 'apps/mobile/src/session/planted.ts']) {
      expect(await lint("console.log('x');\n", file)).toContain(
        'no-console: Unexpected console statement.',
      );
    }
  });

  it('refuses a bare TextInput on the self-ID and answers screens only', async () => {
    const code = "import { TextInput } from 'react-native';\nexport const used = [TextInput];\n";
    for (const file of [
      SELF_ID,
      ANSWERS,
      ANSWERS_SCREENS,
      ANSWERS_ROUTE,
      OVERRIDE_ROW,
      OVERRIDE_ROUTE,
    ]) {
      expect((await lint(code, file)).some((m) => m.startsWith('no-restricted-imports'))).toBe(
        true,
      );
    }
    expect(await lint(code, SCREEN)).toEqual([]);
  });

  it('keeps the guarded modules refused on the sensitive screens too', async () => {
    const messages = await lint(used(GUARDED[1] ?? ''), SELF_ID);
    expect(messages.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });

  it('still refuses a model SDK in the app', async () => {
    const code = "import A from '@anthropic-ai/sdk';\nexport const used = [A];\n";
    for (const file of [SCREEN, SECURITY]) {
      expect((await lint(code, file)).some((m) => m.startsWith('no-restricted-imports'))).toBe(
        true,
      );
    }
  });
});
