/**
 * Interview prep pack builder (T-601 design §2–§7). One run per `workflow.prep_pack` request:
 *
 * 1. In the owner's transaction: the application's job and company, its requirements, the user's
 *    roles and citable facts, voice, other recent postings of the company, and the user's name
 *    parts (in memory only, for the brief check). Stories citing a fact that is no longer citable
 *    are hidden first.
 * 2. Outside any transaction: questions and asks (deterministic), STAR stories (`draftStarStories`,
 *    one retry that carries issue codes only), and the company brief (`companyBrief`, no retry).
 *    Every story sentence passes the T-401 checks; every brief claim is backed by a cited source.
 * 3. In the owner's transaction: stories upserted (the user's edits are kept), the story map and
 *    gaps computed over every visible story, the pack saved and audited.
 *
 * A brief failure never fails the pack: it is saved as `partial` with `brief_status =
 * 'unavailable'`. Nothing here logs or puts on a span any fact, story, posting or brief text.
 */
import {
  buildVoiceContext,
  checkStories,
  gapsFor,
  isCompetency,
  mapStories,
  postingTermsFrom,
  selectQuestions,
  storyText,
  type CheckedStory,
  isJob,
  kindLabel,
  type CitableFact,
  type PrepGap,
  type ProvenanceIssue,
  type SourceRole,
  type Stage,
  type StoryForMap,
} from '@autopilot/core';
import {
  auditPrepPack,
  hideStoriesWithUncitableFacts,
  listStories,
  loadOtherPostings,
  loadPrepJob,
  loadPrepRequirements,
  loadTailoringInputs,
  loadUserNameParts,
  savePrepPack,
  setStoryQuestions,
  upsertStories,
  type DataAccess,
  type OtherPosting,
  type PrepJob,
  type StoryRow,
  type StoryWrite,
} from '@autopilot/db';
import { interviewPacksFor, loadInterviewPacks } from '@autopilot/intents';
import type { InterviewPack } from '@autopilot/core';
import {
  STAR_LIMITS,
  companyBrief,
  draftStarStories,
  isLlmError,
  type Gateway,
} from '@autopilot/llm-gateway';
import { currentOrigin, withSpan } from '@autopilot/observability';
import { draftCompanyBrief, type BriefOutcome } from './brief.js';
import { uuidv5 } from './ids.js';

/** Bumped when the stored pack's shape changes. */
export const PREP_PACK_VERSION = 1;

export interface PrepPackDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
  /** Interview packs; loaded from packages/intents when omitted. */
  readonly packs?: readonly InterviewPack[];
  readonly now?: () => Date;
}

export interface PrepPackBuild {
  readonly userId: string;
  readonly applicationId: string;
  readonly interviewItemId: string;
  readonly stage: Stage;
}

export type StoriesOutcome = 'ok' | 'no_facts' | 'declined' | 'over_budget' | 'failed';

export type PrepPackOutcome =
  | {
      readonly status: 'ready' | 'partial';
      readonly packId: string;
      readonly questions: number;
      readonly stories: number;
      readonly droppedStories: number;
      readonly gaps: number;
      readonly storiesOutcome: StoriesOutcome;
      readonly briefStatus: BriefOutcome;
      readonly claimsKept: number;
    }
  | { readonly status: 'skipped'; readonly reason: 'not_found' };

interface Loaded {
  readonly job: PrepJob;
  readonly roles: readonly SourceRole[];
  readonly facts: readonly CitableFact[];
  readonly skills: readonly string[];
  readonly voice: ReturnType<typeof buildVoiceContext>;
  readonly requirements: Awaited<ReturnType<typeof loadPrepRequirements>>;
  readonly others: readonly OtherPosting[];
  readonly nameParts: readonly string[];
}

let cachedPacks: readonly InterviewPack[] | null = null;
const defaultPacks = (): readonly InterviewPack[] => (cachedPacks ??= loadInterviewPacks());

export async function buildPrepPack(
  deps: PrepPackDeps,
  req: PrepPackBuild,
): Promise<PrepPackOutcome> {
  return withSpan(
    'coach.prep_pack',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.status === 'skipped' ? out.reason : out.status);
      if (out.status !== 'skipped') {
        span.setAttribute('stories', out.stories);
        span.setAttribute('claimsKept', out.claimsKept);
        span.setAttribute('briefStatus', out.briefStatus);
      }
      return out;
    },
    { applicationId: req.applicationId },
  );
}

async function load(deps: PrepPackDeps, req: PrepPackBuild): Promise<Loaded | null> {
  return deps.data.withUserTx(req.userId, async (tx) => {
    const job = await loadPrepJob(tx, req.userId, req.applicationId);
    if (job === null) return null;
    await hideStoriesWithUncitableFacts(tx, req.userId);
    const inputs = await loadTailoringInputs(tx, req.userId, job.jobId);
    if (inputs === null) return null;
    return {
      job,
      roles: inputs.roles,
      facts: inputs.facts,
      skills: [...inputs.skills, ...inputs.facts.flatMap((f) => f.tools ?? [])],
      voice: buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases),
      requirements: await loadPrepRequirements(tx, job.jobId),
      others: job.company === null ? [] : await loadOtherPostings(tx, job.company.id, job.jobId),
      nameParts: await loadUserNameParts(tx, req.userId),
    };
  });
}

/** Whole years from the earliest role start to the latest end (or now); null without dates. */
export function yearsFromRoles(roles: readonly SourceRole[], now: Date): number | null {
  // Years of work: a course or a project adds none (T-844).
  const jobs = roles.filter(isJob);
  const starts = jobs.flatMap((r) => (r.startDate === null ? [] : [Date.parse(r.startDate)]));
  if (starts.length === 0) return null;
  const ends = jobs.map((r) =>
    r.isCurrent || r.endDate === null ? now.getTime() : Date.parse(r.endDate),
  );
  const years = (Math.max(...ends) - Math.min(...starts)) / (365.25 * 86_400_000);
  return Number.isFinite(years) && years >= 0 ? Math.floor(years) : null;
}

/** Facts grouped by role, in role order, within the route's limits. */
function storyItems(roles: readonly SourceRole[], facts: readonly CitableFact[]) {
  return roles
    .map((r) => ({
      itemId: r.id,
      role: {
        title: r.title.slice(0, 200),
        employer: r.employer?.slice(0, 200) ?? null,
        ...kindLabel(r),
      },
      facts: facts
        .filter((f) => f.itemId === r.id)
        .slice(0, STAR_LIMITS.factsPerItem)
        .map((f) => ({ id: f.id, text: f.text.slice(0, STAR_LIMITS.factChars) })),
    }))
    .filter((i) => i.facts.length > 0)
    .slice(0, STAR_LIMITS.items);
}

async function draftStories(
  deps: PrepPackDeps,
  req: PrepPackBuild,
  l: Loaded,
  competencies: readonly string[],
  postingTerms: readonly string[],
): Promise<{
  outcome: StoriesOutcome;
  stories: readonly CheckedStory[];
  dropped: number;
}> {
  const items = storyItems(l.roles, l.facts);
  if (items.length === 0) return { outcome: 'no_facts', stories: [], dropped: 0 };
  const sentFacts = new Set(items.flatMap((i) => i.facts.map((f) => f.id)));
  const ctx = {
    facts: l.facts.filter((f) => sentFacts.has(f.id)),
    roles: l.roles.map((r) => ({
      itemId: r.id,
      title: r.title,
      employer: r.employer,
      kind: r.kind,
    })),
    postingTerms,
    bannedPhrases: l.voice.bannedPhrases,
  };
  const base = {
    items,
    competencies,
    voice: {
      styleHints: l.voice.styleHints.slice(0, 8),
      bannedPhrases: l.voice.bannedPhrases.slice(0, 120),
    },
  };
  let retry: { issueCodes: string[]; droppedPaths: string[] } | null = null;
  let dropped = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let output;
    try {
      ({ output } = await deps.gateway.run(
        draftStarStories,
        { userId: req.userId },
        { ...base, retry },
      ));
    } catch (err) {
      if (isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable'))
        return { outcome: 'over_budget', stories: [], dropped };
      if (isLlmError(err)) return { outcome: 'failed', stories: [], dropped };
      throw err;
    }
    if (output.declined !== null && output.stories.length === 0)
      return { outcome: 'declined', stories: [], dropped };
    const checked = checkStories(output.stories, ctx);
    dropped += checked.droppedStories;
    if (checked.stories.length > 0 || attempt === 2)
      return {
        outcome: checked.stories.length > 0 ? 'ok' : 'failed',
        stories: checked.stories,
        dropped,
      };
    // The retry sees codes and paths only: rejected text never re-enters a prompt.
    retry = retryOf(checked.issues);
  }
  return { outcome: 'failed', stories: [], dropped };
}

function retryOf(issues: readonly ProvenanceIssue[]) {
  return {
    issueCodes: [...new Set(issues.map((i) => i.code))].slice(0, 30),
    droppedPaths: [...new Set(issues.map((i) => i.path))].slice(0, 40),
  };
}

const partText = (
  s: CheckedStory,
  p: 'situation' | 'task' | 'action' | 'result',
): string | null => {
  const t = s[p]
    .map((x) => x.text)
    .join(' ')
    .trim();
  return t === '' ? null : t;
};

const toWrite = (s: CheckedStory): StoryWrite => ({
  itemId: s.itemId,
  title: s.title,
  competencies: s.competencies,
  situation: partText(s, 'situation'),
  task: partText(s, 'task'),
  action: partText(s, 'action') ?? '',
  result: partText(s, 'result'),
  factIds: s.factIds,
});

const forMap = (s: StoryRow): StoryForMap => ({
  id: s.id,
  title: s.title,
  competencies: s.competencies.filter(isCompetency),
  text: storyText({
    situation: s.situation === null ? [] : [{ text: s.situation, factIds: [] }],
    task: s.task === null ? [] : [{ text: s.task, factIds: [] }],
    action: [{ text: s.action, factIds: [] }],
    result: s.result === null ? [] : [{ text: s.result, factIds: [] }],
  }),
  hasResult: s.result !== null && s.result.trim() !== '',
});

interface Built {
  readonly loaded: Loaded;
  readonly selected: ReturnType<typeof selectQuestions>;
  readonly stories: Awaited<ReturnType<typeof draftStories>>;
  readonly brief: Awaited<ReturnType<typeof draftCompanyBrief>>;
  readonly now: Date;
}

/** Saves stories and the pack in the owner's transaction; maps over every visible story. */
async function save(
  deps: PrepPackDeps,
  req: PrepPackBuild,
  b: Built,
): Promise<{ packId: string; status: 'ready' | 'partial'; gaps: number }> {
  const { loaded: l, selected, stories, brief, now } = b;
  return deps.data.withUserTx(req.userId, async (tx) => {
    await upsertStories(tx, req.userId, stories.stories.map(toWrite));
    const visible = await listStories(tx, req.userId);
    const mapped = visible.map(forMap);
    const map = mapStories(selected.questions, mapped);
    const gaps: PrepGap[] = gapsFor({
      questions: selected.questions,
      map,
      requirements: l.requirements,
      skills: l.skills,
      yearsExperience: yearsFromRoles(l.roles, now),
      stories: mapped,
      hasCitableFacts: l.facts.length > 0,
    });
    const qid = (key: string): string => uuidv5(key);
    const questionIdsByStory = new Map<string, string[]>(visible.map((s) => [s.id, []]));
    for (const [key, ids] of Object.entries(map))
      for (const id of ids) questionIdsByStory.get(id)?.push(qid(key));
    await setStoryQuestions(tx, req.userId, questionIdsByStory);

    const status: 'ready' | 'partial' =
      stories.outcome === 'ok' && brief.status !== 'unavailable' ? 'ready' : 'partial';
    const packId = await savePrepPack(tx, req.userId, {
      applicationId: req.applicationId,
      interviewItemId: req.interviewItemId,
      stage: req.stage,
      status,
      questions: {
        questions: selected.questions.map((q) => ({
          id: qid(q.key),
          key: q.key,
          text: q.text,
          kind: q.kind,
          competencies: q.competencies,
          storyIds: map[q.key] ?? [],
        })),
        asks: selected.asks,
        gaps,
        stories: { outcome: stories.outcome, dropped: stories.dropped },
      },
      sources: brief.refs,
      factIds: [...new Set(visible.flatMap((s) => s.factIds))].sort(),
      briefStatus: brief.status,
      brief: { claims: brief.claims, reason: brief.reason },
      promptVersions: {
        draftStarStories: draftStarStories.prompt.version,
        companyBrief: companyBrief.prompt.version,
      },
      packVersion: PREP_PACK_VERSION,
    });
    await auditPrepPack(tx, req.userId, packId, status, currentOrigin().traceId);
    return { packId, status, gaps: gaps.length };
  });
}

async function run(deps: PrepPackDeps, req: PrepPackBuild): Promise<PrepPackOutcome> {
  const l = await load(deps, req);
  if (l === null) return { status: 'skipped', reason: 'not_found' };
  const now = deps.now?.() ?? new Date();

  const { common, family } = interviewPacksFor(deps.packs ?? defaultPacks(), l.job.familyKey);
  const selected = selectQuestions({
    common,
    family,
    requirements: l.requirements,
    stage: req.stage,
  });
  const postingTerms = postingTermsFrom(l.requirements);

  const stories = await draftStories(deps, req, l, selected.postingCompetencies, postingTerms);
  const brief = await draftCompanyBrief(deps.gateway, req.userId, l, postingTerms);

  const result = await save(deps, req, { loaded: l, selected, stories, brief, now });

  return {
    status: result.status,
    packId: result.packId,
    questions: selected.questions.length,
    stories: stories.stories.length,
    droppedStories: stories.dropped,
    gaps: result.gaps,
    storiesOutcome: stories.outcome,
    briefStatus: brief.status,
    claimsKept: brief.claims.length,
  };
}
