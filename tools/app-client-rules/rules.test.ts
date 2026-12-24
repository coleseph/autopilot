// T-904 section 5.3: each rule that keeps packages/app-client portable fires on planted source, and
// the repository's ESLint config applies them to the package.
import { ESLint, Linter } from 'eslint';
import { fileURLToPath } from 'node:url';
import { parser } from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import {
  APP_CLIENT_GLOBALS,
  APP_CLIENT_SYNTAX,
  appClientImportPatterns,
} from '../eslint/app-client-rules.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function lint(code: string, allowVitest = false): string[] {
  const linter = new Linter();
  const config: Linter.Config[] = [
    {
      files: ['**/*.ts'],
      languageOptions: { parser, sourceType: 'module' },
      rules: {
        'no-restricted-globals': ['error', ...APP_CLIENT_GLOBALS],
        'no-restricted-imports': ['error', { patterns: appClientImportPatterns(allowVitest) }],
        'no-restricted-syntax': ['error', ...APP_CLIENT_SYNTAX],
      },
    },
  ];
  const messages = linter.verify(code, config, { filename: 'packages/app-client/src/planted.ts' });
  return messages.map((m) => `${m.ruleId ?? 'parse'}: ${m.message.slice(0, 40)}`);
}

describe('app-client portability rules', () => {
  it.each([
    ['process', 'export const a = process.env.X;'],
    ['Buffer', 'export const a = Buffer.from("x");'],
    ['window', 'export const a = window.location;'],
    ['document', 'export const a = document.cookie;'],
    ['localStorage', 'export const a = localStorage.getItem("x");'],
    ['fetch', 'export const a = fetch("/x");'],
    ['crypto', 'export const a = crypto.getRandomValues(new Uint8Array(4));'],
    ['setImmediate', 'setImmediate(() => 1);'],
  ])('refuses the global %s', (_n, code) => {
    expect(lint(code).some((m) => m.startsWith('no-restricted-globals'))).toBe(true);
  });

  it.each([
    ['react', "import { useState } from 'react';"],
    ['react-native', "import { Platform } from 'react-native';"],
    ['expo', "import * as C from 'expo-crypto';"],
    ['node:fs', "import { readFileSync } from 'node:fs';"],
    ['another package', "import { x } from '@autopilot/db';"],
    ['an app', "import { x } from '@autopilot/web';"],
    ['vitest in source', "import { it } from 'vitest';"],
  ])('refuses an import of %s', (_n, code) => {
    expect(lint(code).some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });

  it('allows contracts, core, relative paths and, in tests, vitest', () => {
    const ok = [
      "import { callRoute } from '@autopilot/contracts';",
      "import { bucketOf } from '@autopilot/core';",
      "import { x } from './x.js';",
      "import { y } from '../y.js';",
    ].join('\n');
    expect(lint(ok)).toEqual([]);
    expect(lint("import { it } from 'vitest';", true)).toEqual([]);
  });

  it.each([
    ['Date.now()', 'export const t = Date.now();'],
    ['new Date()', 'export const t = new Date();'],
    ['Math.random()', 'export const r = Math.random();'],
    ['toLocaleString()', 'export const s = (1).toLocaleString();'],
    ['toLocaleDateString()', 'export const s = new Date(0).toLocaleDateString();'],
    ['new Intl.DateTimeFormat()', 'export const f = new Intl.DateTimeFormat();'],
  ])('refuses %s', (_n, code) => {
    expect(lint(code).some((m) => m.startsWith('no-restricted-syntax'))).toBe(true);
  });

  it('allows a named locale and a Date built from an argument', () => {
    const ok = [
      "export const a = (1).toLocaleString('en-US');",
      'export const b = new Date(0);',
      "export const c = new Intl.DateTimeFormat('en-US');",
    ].join('\n');
    expect(lint(ok)).toEqual([]);
  });

  it('is applied to the package by the repository config, tests included', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const file of ['packages/app-client/src/run.ts', 'packages/app-client/src/run.test.ts']) {
      const config = (await eslint.calculateConfigForFile(file)) as {
        rules: Record<string, unknown[]>;
      };
      expect(config.rules['no-restricted-globals']?.length).toBeGreaterThan(10);
      expect(JSON.stringify(config.rules['no-restricted-syntax'])).toContain('Math');
      expect(JSON.stringify(config.rules['no-restricted-imports'])).toContain('contracts');
    }
  });
});
