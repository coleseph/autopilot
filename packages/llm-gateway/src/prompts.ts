/**
 * Prompt files are versioned by content: the version stored in llm_calls.prompt_version is
 * `<name>@<first 12 hex of sha256(file)>`, so any edit changes the version, invalidates the
 * response cache and the replay fixtures for that route.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Prompt {
  readonly name: string;
  readonly text: string;
  readonly hash: string;
  readonly version: string;
}

const PROMPT_DIR = new URL('../prompts/', import.meta.url);

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function promptFromText(name: string, text: string): Prompt {
  if (!/^[a-z][a-z0-9-]{1,60}$/.test(name)) throw new Error(`invalid prompt name ${name}`);
  const hash = sha256(text);
  return { name, text, hash, version: `${name}@${hash.slice(0, 12)}` };
}

export function loadPrompt(name: string): Prompt {
  const path = fileURLToPath(new URL(`${name}.md`, PROMPT_DIR));
  return promptFromText(name, readFileSync(path, 'utf8'));
}
