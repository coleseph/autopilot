import {
  BLOCK_WARNING,
  FACT_LABEL,
  VISIBILITY_FAILURE_TEXT,
  visibilityStatus,
  type VisibilityFacts,
  type VisibilityView,
} from '@autopilot/app-client/visibility';
import { ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { serverDeps } from '../../../../lib/server-api.js';
import { loadBlockSuggestions, loadVisibility } from '../../../../lib/visibility-api.js';
import { renewVisibilityAction, saveVisibilityAction, stopVisibilityAction } from './actions.js';

export const metadata: Metadata = { title: 'Let employers find me' };
export const dynamic = 'force-dynamic';

const NOTICE = {
  saved: 'Saved. The 60 days run from when you first turned this on or last renewed.',
  renewed: 'Renewed for another 60 days.',
  stopped: 'Stopped. Your card was removed.',
} as const;

const FACT_KEYS = Object.keys(FACT_LABEL) as (keyof VisibilityFacts)[];

interface Block {
  readonly companyId: string;
  readonly name: string;
  readonly source: 'current_job' | 'past_job' | 'added';
  readonly ticked: boolean;
}

/** What the card would show, in the words an employer would see. */
function Card({ view }: { readonly view: VisibilityView }) {
  const c = view.card;
  if (c === null) return null;
  return (
    <section aria-label="What employers see">
      <h2>What employers see</h2>
      <p>
        {c.levelBand.replaceAll('_', ' ')} {c.roleFamily}
        {c.regionCode === null ? '' : `, ${c.regionCode}`}
        {c.workModes.length === 0 ? '' : `, ${c.workModes.join(' or ')}`}
      </p>
      {c.skillKeys.length === 0 ? null : <p>Skills: {c.skillKeys.join(', ')}</p>}
    </section>
  );
}

function Form({
  view,
  blocks,
  unmatched,
}: {
  readonly view: VisibilityView;
  readonly blocks: readonly Block[];
  readonly unmatched: readonly string[];
}) {
  return (
    <form action={saveVisibilityAction}>
      <fieldset>
        <legend>What your card shows (your role and level always show)</legend>
        {FACT_KEYS.map((k) => (
          <label key={k}>
            <input type="checkbox" name={k} defaultChecked={view.chosenFacts[k]} /> {FACT_LABEL[k]}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Hide your card from these companies</legend>
        {blocks.length === 0 ? <p>No companies to suggest.</p> : null}
        {blocks.map((b) => (
          <label key={b.companyId}>
            <input
              type="checkbox"
              name={`block:${b.companyId}`}
              value={b.source}
              defaultChecked={b.ticked}
            />{' '}
            {b.name}
          </label>
        ))}
        {unmatched.length === 0 ? null : (
          <p>
            We could not match these employers, so they are not blocked: {unmatched.join(', ')}.
          </p>
        )}
      </fieldset>
      <p>{BLOCK_WARNING}</p>
      <label>
        <input type="checkbox" name="warning" required /> I have read this
      </label>
      <button type="submit">
        {view.status === 'active' ? 'Save changes' : 'Turn on for 60 days'}
      </button>
    </form>
  );
}

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function VisibilityPage({ searchParams }: Props) {
  const q = await searchParams;
  const deps = await serverDeps();
  const [view, sugg] = await Promise.all([loadVisibility(deps), loadBlockSuggestions(deps)]);
  const notice =
    typeof q.visibility === 'string' && Object.hasOwn(NOTICE, q.visibility)
      ? NOTICE[q.visibility as keyof typeof NOTICE]
      : undefined;
  const err = typeof q.error === 'string' && Object.hasOwn(VISIBILITY_FAILURE_TEXT, q.error);
  if (!view.ok || !sugg.ok)
    return (
      <ErrorState
        title="Could not load this page"
        description={
          VISIBILITY_FAILURE_TEXT[view.ok ? (sugg.ok ? 'unavailable' : sugg.reason) : view.reason]
        }
      />
    );
  const chosen = new Map(view.value.blocks.map((b) => [b.companyId, b]));
  const blocks: Block[] = [
    ...view.value.blocks.map((b) => ({ ...b, ticked: true })),
    ...sugg.value.matches
      .filter((m) => !chosen.has(m.companyId))
      .map((m) => ({ ...m, ticked: view.value.status !== 'active' })),
  ];
  return (
    <>
      <PageHeader
        title="Let employers find me"
        description="Off until you turn it on. Employers see an anonymous card, never your name, and it ends on its own after 60 days."
      />
      {notice === undefined ? null : <p role="status">{notice}</p>}
      {err ? (
        <p role="alert">
          {VISIBILITY_FAILURE_TEXT[q.error as keyof typeof VISIBILITY_FAILURE_TEXT]}
        </p>
      ) : null}
      <p>{visibilityStatus(view.value)}</p>
      <Card view={view.value} />
      {view.value.status === 'active' ? (
        <div>
          <form action={renewVisibilityAction}>
            <button type="submit">Renew for 60 days</button>
          </form>
          <form action={stopVisibilityAction}>
            <button type="submit">Stop and remove my card</button>
          </form>
        </div>
      ) : null}
      <Form view={view.value} blocks={blocks} unmatched={sugg.value.unmatched} />
    </>
  );
}
