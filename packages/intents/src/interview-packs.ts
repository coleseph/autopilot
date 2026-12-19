/**
 * Interview question packs (T-601 design §4.1). Reviewed content in packages/intents/interview-packs:
 * `_common.yaml` applies to every role, and one file per title family (the same family keys as the
 * T-207 screener packs) adds role questions and questions to ask. Validated here; selection is pure
 * code in packages/core/src/coach.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { COMPETENCIES, STAGES, type InterviewPack } from '@autopilot/core';
import { parse } from 'yaml';
import { z } from 'zod';

const PackStage = z.enum(STAGES.filter((s) => s !== 'unknown') as [string, ...string[]]);
const Text = z.string().trim().min(10).max(200);
const Stages = z.array(PackStage).min(1).max(4);

const QuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z-]*-iq-\d{2}$/),
    text: Text,
    kind: z.enum(['behavioral', 'role', 'motivation']),
    competencies: z.array(z.enum(COMPETENCIES)).min(1).max(3),
    stages: Stages,
  })
  .strict();

const AskSchema = z
  .object({ id: z.string().regex(/^[a-z][a-z-]*-ask-\d{2}$/), text: Text, stages: Stages })
  .strict();

export const InterviewPackSchema = z
  .object({
    family: z.string().regex(/^(?:_common|[a-z][a-z-]*)$/),
    title: z.string().min(3).max(80),
    research_notes: z.string().min(20).max(1_000),
    questions: z.array(QuestionSchema).min(10).max(30),
    asks: z.array(AskSchema).min(5).max(10),
  })
  .strict()
  .superRefine((p, ctx) => {
    const ids = [...p.questions.map((q) => q.id), ...p.asks.map((a) => a.id)];
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate id' });
    if (p.family === '_common' && p.questions.length < 20)
      ctx.addIssue({ code: 'custom', message: '_common needs at least 20 questions' });
    if (p.family !== '_common' && p.questions.length > 20)
      ctx.addIssue({ code: 'custom', message: 'a family pack has at most 20 questions' });
  });

const PACKS_DIR = new URL('../interview-packs/', import.meta.url);

/** Loads and validates every interview pack. Throws on the first invalid file, naming it. */
export function loadInterviewPacks(dir: URL = PACKS_DIR): InterviewPack[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort();
  return files.map((f) => {
    const parsed = InterviewPackSchema.safeParse(parse(readFileSync(new URL(f, dir), 'utf8')));
    if (!parsed.success) throw new Error(`interview pack ${f} is invalid: ${parsed.error.message}`);
    if (`${parsed.data.family}.yaml` !== f)
      throw new Error(`interview pack ${f} names family ${parsed.data.family}`);
    return parsed.data as InterviewPack;
  });
}

/** The shared pack and the family's pack (null when the family has none). */
export function interviewPacksFor(
  packs: readonly InterviewPack[],
  familyKey: string | null,
): { common: InterviewPack; family: InterviewPack | null } {
  const common = packs.find((p) => p.family === '_common');
  if (common === undefined) throw new Error('interview packs: _common.yaml is missing');
  const family =
    familyKey === null
      ? null
      : (packs.find((p) => p.family === familyKey && p.family !== '_common') ?? null);
  return { common, family };
}
