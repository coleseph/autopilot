import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Runs only the planted order-dependent file (T-814 AC 4), for the flake reporter's self-test. */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: { include: ['*.planted.ts'], watch: false },
});
