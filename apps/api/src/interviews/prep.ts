/**
 * Interview prep pack reads and the user's story actions (T-601 design §9). Every call runs in the
 * user's RLS transaction after the route's ownership check. The stored pack is parsed before it is
 * returned, so a malformed row becomes an empty pack, never a 500 with partial data.
 */
import { AppError, type PrepPack, type PrepStory } from '@autopilot/contracts';
import {
  auditCoachAction,
  editStory,
  enqueuePrepPack,
  factTexts,
  getPrepPack,
  hideStory,
  interviewItemApplication,
  listStories,
  markPrepPackBuilding,
  prepRequestsToday,
  type StoryEdit,
  type StoryRow,
  type Tx,
} from '@autopilot/db';
import { currentTraceId, injectCarrier } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/** Regenerations per interview item per day (design §2). */
export const PREP_REGENERATIONS_PER_DAY = 3;

const Question = z.object({
  id: z.uuid(),
  key: z.string(),
  text: z.string(),
  kind: z.enum(['behavioral', 'role', 'motivation']),
  competencies: z.array(z.string()),
  storyIds: z.array(z.uuid()),
});
const StoredGap = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('requirement_unmet'), requirementId: z.uuid(), term: z.string() }),
  z.object({ kind: z.literal('question_unanswered'), questionKey: z.string() }),
  z.object({ kind: z.literal('no_result'), storyId: z.uuid() }),
  z.object({ kind: z.literal('no_citable_facts') }),
]);
const StoredQuestions = z.object({
  questions: z.array(Question),
  asks: z.array(z.object({ key: z.string(), text: z.string() })),
  gaps: z.array(StoredGap),
  stories: z.object({
    outcome: z.enum(['ok', 'no_facts', 'declined', 'over_budget', 'failed']),
  }),
});
const StoredBrief = z.object({
  claims: z.array(
    z.object({
      text: z.string(),
      sourceIds: z.array(z.string()),
      topic: z.enum(['product', 'team', 'stack', 'mission', 'hiring', 'other']),
    }),
  ),
});
const StoredSources = z.array(
  z.object({
    id: z.string(),
    kind: z.enum(['posting', 'company']),
    title: z.string().nullable(),
    url: z.string().nullable(),
  }),
);
const STAGES = ['recruiter_screen', 'hiring_manager', 'technical', 'onsite', 'unknown'] as const;
const PACK_STATUSES = ['building', 'ready', 'partial', 'failed'] as const;
const BRIEF_STATUSES = ['ready', 'thin', 'unavailable'] as const;

const oneOf = <T extends string>(xs: readonly T[], v: string | null, d: T): T =>
  v !== null && (xs as readonly string[]).includes(v) ? (v as T) : d;

/** Only https links are shown (a stored http posting URL is dropped, not followed). */
const httpsOnly = (u: string | null): string | null =>
  u !== null && /^https:\/\/[^\s]+$/u.test(u) && z.url().safeParse(u).success ? u : null;

type FactText = { readonly id: string; readonly text: string };

export const toPrepStory = (s: StoryRow, facts: ReadonlyMap<string, string>): PrepStory => ({
  id: s.id,
  title: s.title,
  competencies: s.competencies,
  situation: s.situation,
  task: s.task,
  action: s.action,
  result: s.result,
  factIds: s.factIds,
  facts: s.factIds.flatMap((id): FactText[] => {
    const text = facts.get(id);
    return text === undefined ? [] : [{ id, text }];
  }),
  edited: s.editedAt !== null,
});

async function withFacts(tx: Tx, userId: string, rows: readonly StoryRow[]): Promise<PrepStory[]> {
  const texts = await factTexts(tx, userId, [...new Set(rows.flatMap((r) => r.factIds))]);
  const byId = new Map(texts.map((f) => [f.id, f.text]));
  return rows.map((r) => toPrepStory(r, byId));
}

const empty = (
  itemId: string,
  applicationId: string | null,
  status: PrepPack['status'],
): PrepPack => ({
  itemId,
  applicationId,
  status,
  stage: 'unknown',
  questions: [],
  asks: [],
  gaps: [],
  stories: [],
  storiesOutcome: null,
  brief: { status: null, claims: [], sources: [] },
  updatedAt: null,
});

export async function readPrepPack(tx: Tx, userId: string, itemId: string): Promise<PrepPack> {
  const item = await interviewItemApplication(tx, userId, itemId);
  if (item === null) throw new AppError('not_found', 'Not found');
  if (item.applicationId === null) return empty(itemId, null, 'needs_link');
  const row = await getPrepPack(tx, userId, item.applicationId);
  if (row === null) return empty(itemId, item.applicationId, 'none');
  const stories = await withFacts(tx, userId, await listStories(tx, userId));
  const visible = new Set(stories.map((s) => s.id));
  const q = StoredQuestions.safeParse(row.questions);
  const brief = StoredBrief.safeParse(row.brief);
  const sources = StoredSources.safeParse(row.sources);
  const questions = q.success ? q.data.questions : [];
  const idOfKey = new Map(questions.map((x) => [x.key, x.id]));
  return {
    itemId,
    applicationId: item.applicationId,
    status: oneOf(PACK_STATUSES, row.status, 'failed'),
    stage: oneOf(STAGES, row.stage, 'unknown'),
    questions: questions.map((x) => ({
      id: x.id,
      text: x.text,
      kind: x.kind,
      competencies: x.competencies,
      storyIds: x.storyIds.filter((id) => visible.has(id)),
    })),
    asks: q.success ? q.data.asks : [],
    gaps: (q.success ? q.data.gaps : []).flatMap((g): PrepPack['gaps'] => {
      if (g.kind === 'question_unanswered') {
        const questionId = idOfKey.get(g.questionKey);
        return questionId === undefined ? [] : [{ kind: g.kind, questionId }];
      }
      if (g.kind === 'no_result' && !visible.has(g.storyId)) return [];
      return [g];
    }),
    stories,
    storiesOutcome: q.success ? q.data.stories.outcome : null,
    brief: {
      status:
        row.briefStatus === null ? null : oneOf(BRIEF_STATUSES, row.briefStatus, 'unavailable'),
      claims: brief.success ? brief.data.claims : [],
      sources: (sources.success ? sources.data : []).map((s) => ({
        id: s.id,
        kind: s.kind,
        title: s.title,
        url: httpsOnly(s.url),
      })),
    },
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function regeneratePrepPack(
  tx: Tx,
  userId: string,
  itemId: string,
  stage: (typeof STAGES)[number],
): Promise<{ itemId: string; status: 'building' }> {
  const item = await interviewItemApplication(tx, userId, itemId);
  if (item === null) throw new AppError('not_found', 'Not found');
  if (item.applicationId === null)
    throw new AppError('conflict', 'Link this interview to an application to get a prep pack');
  if ((await prepRequestsToday(tx, userId, itemId)) >= PREP_REGENERATIONS_PER_DAY)
    throw new AppError('rate_limited', 'You can rebuild this prep pack 3 times a day');
  const traceId = currentTraceId() ?? null;
  const trace = injectCarrier();
  await enqueuePrepPack(
    tx,
    {
      userId,
      applicationId: item.applicationId,
      interviewItemId: itemId,
      stage,
      ...(trace === undefined ? {} : { trace }),
    },
    randomUUID(),
  );
  await markPrepPackBuilding(tx, userId, item.applicationId);
  await auditCoachAction(tx, userId, 'prep_pack.requested', 'interview_item', itemId, traceId);
  return { itemId, status: 'building' };
}

export async function editOwnStory(
  tx: Tx,
  userId: string,
  storyId: string,
  edit: StoryEdit,
): Promise<PrepStory> {
  const story = await editStory(tx, userId, storyId, edit);
  if (story === null) throw new AppError('not_found', 'Not found');
  await auditCoachAction(tx, userId, 'story.edited', 'story', storyId, currentTraceId() ?? null);
  const [out] = await withFacts(tx, userId, [story]);
  if (out === undefined) throw new AppError('not_found', 'Not found');
  return out;
}

export async function hideOwnStory(
  tx: Tx,
  userId: string,
  storyId: string,
): Promise<{ storyId: string; hidden: true }> {
  if (!(await hideStory(tx, userId, storyId))) throw new AppError('not_found', 'Not found');
  await auditCoachAction(tx, userId, 'story.hidden', 'story', storyId, currentTraceId() ?? null);
  return { storyId, hidden: true };
}
