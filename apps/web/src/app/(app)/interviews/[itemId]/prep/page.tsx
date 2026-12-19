import type { PrepPack, PrepStory } from '@autopilot/contracts';
import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  InterviewsUnavailableError,
  getInterviewSource,
} from '../../../../../interviews/source.js';
import {
  BRIEF_TEXT,
  ERROR,
  NOTICE,
  PREP_TABS,
  STAGE_LABEL,
  STAGE_ORDER,
  gapText,
  statusText,
  tabOf,
  type PrepTab,
} from '../../../../../lib/prep-view.js';
import { editStoryAction, hideStoryAction, regenerateAction } from './actions.js';

export const metadata: Metadata = { title: 'Interview prep' };
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ itemId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ q }: { q: Record<string, string | string[] | undefined> }) {
  const error = one(q.error);
  const notice = one(q.notice);
  if (error !== undefined)
    return <p role="alert">{Object.hasOwn(ERROR, error) ? ERROR[error] : ERROR.unavailable}</p>;
  if (notice !== undefined && Object.hasOwn(NOTICE, notice))
    return <p role="status">{NOTICE[notice]}</p>;
  return null;
}

function Tabs({ itemId, current }: { itemId: string; current: PrepTab }) {
  return (
    <nav aria-label="Prep sections">
      <ul>
        {PREP_TABS.map((t) => (
          <li key={t.id}>
            <Link
              className="ap-link-target"
              href={`/interviews/${itemId}/prep?tab=${t.id}`}
              aria-current={t.id === current ? 'page' : undefined}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Rebuild({ pack }: { pack: PrepPack }) {
  const building = pack.status === 'building';
  return (
    <form action={regenerateAction}>
      <input type="hidden" name="itemId" value={pack.itemId} />
      <label htmlFor="prep-stage">Interview stage</label>
      <select className="ap-input" id="prep-stage" name="stage" defaultValue={pack.stage}>
        {STAGE_ORDER.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABEL[s]}
          </option>
        ))}
      </select>
      <Button type="submit" variant="secondary" disabled={building} aria-disabled={building}>
        {building ? 'Rebuilding…' : 'Rebuild for this stage'}
      </Button>
      <p>Rebuilding keeps every story you edited. You can rebuild 3 times a day.</p>
    </form>
  );
}

const PART_LABEL = { situation: 'Situation', task: 'Task', action: 'Action', result: 'Result' };
const PARTS = ['situation', 'task', 'action', 'result'] as const;

function StoryEdit({ s, itemId }: { s: PrepStory; itemId: string }) {
  const f = (k: string) => `story-${s.id}-${k}`;
  return (
    <details>
      <summary>Edit in your words</summary>
      <form action={editStoryAction}>
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="storyId" value={s.id} />
        <label htmlFor={f('title')}>Title</label>
        <input
          className="ap-input"
          id={f('title')}
          name="title"
          defaultValue={s.title}
          minLength={3}
          maxLength={80}
          required
        />
        {PARTS.map((p) => (
          <div key={p}>
            <label htmlFor={f(p)}>{PART_LABEL[p]}</label>
            <textarea
              id={f(p)}
              name={p}
              defaultValue={s[p] ?? ''}
              maxLength={1000}
              rows={3}
              required={p === 'action'}
            />
          </div>
        ))}
        <Button type="submit" variant="secondary">
          Save my words
        </Button>
      </form>
    </details>
  );
}

function Story({ s, itemId }: { s: PrepStory; itemId: string }) {
  return (
    <li id={`story-${s.id}`}>
      <h3>{s.title}</h3>
      {s.edited ? <Badge tone="neutral">Your words</Badge> : null}
      <dl>
        {PARTS.map((p) =>
          s[p] === null ? null : (
            <div key={p}>
              <dt>{PART_LABEL[p]}</dt>
              <dd>{s[p]}</dd>
            </div>
          ),
        )}
      </dl>
      <details>
        <summary>
          {s.edited ? 'Started from these facts' : 'Source facts'} ({s.facts.length})
        </summary>
        <ul>
          {s.facts.map((x) => (
            <li key={x.id}>{x.text}</li>
          ))}
        </ul>
      </details>
      <StoryEdit s={s} itemId={itemId} />
      <form action={hideStoryAction}>
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="storyId" value={s.id} />
        <Button type="submit" variant="secondary">
          Hide this story
        </Button>
      </form>
    </li>
  );
}

function Questions({ pack }: { pack: PrepPack }) {
  const title = new Map(pack.stories.map((s) => [s.id, s.title]));
  if (pack.questions.length === 0) return <p>No questions yet.</p>;
  return (
    <ol>
      {pack.questions.map((q) => (
        <li key={q.id}>
          <p>{q.text}</p>
          {q.storyIds.length === 0 ? (
            <p>No story answers this yet.</p>
          ) : (
            <p>
              Stories to use:{' '}
              {q.storyIds.map((id, i) => (
                <span key={id}>
                  {i > 0 ? ', ' : null}
                  <Link
                    className="ap-link-target"
                    href={`/interviews/${pack.itemId}/prep?tab=stories#story-${id}`}
                  >
                    {title.get(id) ?? 'a story'}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

function Company({ pack }: { pack: PrepPack }) {
  const b = pack.brief;
  if (b.status !== 'ready')
    return <p>{b.status === null ? 'No company brief yet.' : BRIEF_TEXT[b.status]}</p>;
  const number = new Map(b.sources.map((s, i) => [s.id, i + 1]));
  return (
    <>
      <p>From the postings and company record we hold. Each line names its sources.</p>
      <ul>
        {b.claims.map((c) => (
          <li key={c.text}>
            {c.text}{' '}
            {c.sourceIds.map((id) => (
              <a key={id} className="ap-link-target" href={`#source-${id}`}>
                [{number.get(id) ?? '?'}]
              </a>
            ))}
          </li>
        ))}
      </ul>
      <h3>Sources</h3>
      <ol>
        {b.sources.map((s) => (
          <li key={s.id} id={`source-${s.id}`}>
            {s.url === null ? (
              (s.title ?? (s.kind === 'company' ? 'Company record' : 'Job posting'))
            ) : (
              <a className="ap-link-target" href={s.url} rel="noopener noreferrer" target="_blank">
                {s.title ?? s.url} (opens in a new tab)
              </a>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

function Section({ pack, tab }: { pack: PrepPack; tab: PrepTab }) {
  const qText = new Map(pack.questions.map((q) => [q.id, q.text]));
  const sTitle = new Map(pack.stories.map((s) => [s.id, s.title]));
  switch (tab) {
    case 'questions':
      return <Questions pack={pack} />;
    case 'stories':
      return pack.stories.length === 0 ? (
        <p>No stories yet.</p>
      ) : (
        <ul>
          {pack.stories.map((s) => (
            <Story key={s.id} s={s} itemId={pack.itemId} />
          ))}
        </ul>
      );
    case 'gaps':
      return pack.gaps.length === 0 ? (
        <p>No gaps found.</p>
      ) : (
        <ul>
          {pack.gaps.map((g, i) => (
            <li key={i}>
              {gapText(
                g,
                (id) => qText.get(id),
                (id) => sTitle.get(id),
              )}
            </li>
          ))}
        </ul>
      );
    case 'ask':
      return pack.asks.length === 0 ? (
        <p>No questions yet.</p>
      ) : (
        <ul>
          {pack.asks.map((a) => (
            <li key={a.key}>{a.text}</li>
          ))}
        </ul>
      );
    case 'company':
      return <Company pack={pack} />;
  }
}

export default async function PrepPage({ params, searchParams }: Props) {
  const { itemId } = await params;
  const q = await searchParams;
  if (!ID.test(itemId)) notFound();
  let pack: PrepPack | null;
  try {
    pack = await getInterviewSource().prepPack(itemId);
  } catch (e) {
    if (!(e instanceof InterviewsUnavailableError)) throw e;
    return (
      <>
        <h1>Interview prep</h1>
        <ErrorState
          title="Interview prep is not available right now"
          description="We could not load this prep pack. Nothing was changed."
        />
      </>
    );
  }
  if (pack === null) notFound();
  const tab = tabOf(one(q.tab));
  const status = statusText(pack);
  const current = PREP_TABS.find((t) => t.id === tab)?.label ?? 'Questions';
  return (
    <>
      <p>
        <Link className="ap-link-target" href="/interviews">
          Back to interviews
        </Link>
      </p>
      <h1>Interview prep</h1>
      <p>
        Likely questions, stories from your verified experience, and what to ask. Every story line
        comes from your own facts.
      </p>
      <Banner q={q} />
      {status === null ? null : <p role="status">{status}</p>}
      {pack.status === 'needs_link' ? (
        <EmptyState
          title="No prep pack yet"
          description="Link this interview to an application to get a prep pack."
        />
      ) : (
        <>
          <Rebuild pack={pack} />
          <Tabs itemId={pack.itemId} current={tab} />
          <section aria-labelledby="prep-section">
            <h2 id="prep-section">{current}</h2>
            <Section pack={pack} tab={tab} />
          </section>
        </>
      )}
    </>
  );
}
