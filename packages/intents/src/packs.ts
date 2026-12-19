/**
 * Title-family question packs (T-207). A pack lists the screener questions a family's applications
 * usually carry, each mapped to a taxonomy intent. Packs are reviewed content (YAML in
 * packages/intents/packs), validated here and checked against the real matcher in tests: a pack
 * question that the matcher would not resolve to its declared intent is a bug.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

const AnswerType = z.enum([
  'text',
  'long_text',
  'yes_no',
  'single_select',
  'multi_select',
  'number',
  'money',
  'date',
  'url',
  'email',
  'phone',
  'file',
]);

const Text = z.string().trim().min(5).max(300);

export const PackQuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z-]*-\d{2}$/),
    text: Text,
    intent: z.string().regex(/^[a-z0-9_]+$/),
    /** The skill or tool the question names, so the answer can come from the profile's facts. */
    topic: z.string().trim().min(1).max(80).optional(),
    answer_type: AnswerType,
    help: z.string().trim().min(10).max(300),
    variants: z.array(Text).max(5).optional(),
  })
  .strict();
export type PackQuestion = z.infer<typeof PackQuestionSchema>;

export const PackSchema = z
  .object({
    family: z.string().regex(/^[a-z][a-z-]*$/),
    title: z.string().min(3).max(80),
    research_notes: z.string().min(20).max(1_000),
    questions: z.array(PackQuestionSchema).min(10).max(20),
  })
  .strict();
export type Pack = z.infer<typeof PackSchema>;

const PACKS_DIR = new URL('../packs/', import.meta.url);

/** Loads and validates every pack file. Throws on the first invalid pack, naming the file. */
export function loadPacks(dir: URL = PACKS_DIR): Pack[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort();
  return files.map((f) => {
    const parsed = PackSchema.safeParse(parse(readFileSync(new URL(f, dir), 'utf8')));
    if (!parsed.success) throw new Error(`pack ${f} is invalid: ${parsed.error.message}`);
    if (`${parsed.data.family}.yaml` !== f)
      throw new Error(`pack ${f} names family ${parsed.data.family}`);
    return parsed.data;
  });
}

export function packFor(packs: readonly Pack[], familyKey: string): Pack | undefined {
  return packs.find((p) => p.family === familyKey);
}
