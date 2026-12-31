import type { InterviewItem } from '@autopilot/contracts';
import { ActionForm, Section } from '@autopilot/ui';
import Link from 'next/link';
import { KIND_CHOICES, kindViewOf, type KindView } from '../../../../lib/interviews-view.js';
import { interviewAction } from '../actions.js';

function PackText({ view }: { view: KindView }) {
  return (
    <>
      <p>{view.sourceNote}</p>
      <p>{view.expect}</p>
      <p>Usually {view.length}.</p>
      <h3>What is judged</h3>
      <ul>
        {view.judged.map((j) => (
          <li key={j}>{j}</li>
        ))}
      </ul>
      <h3>{view.planTitle}</h3>
      <ol>
        {view.plan.map((d) => (
          <li key={d.day}>
            Day {d.day}
            <ul>
              {d.steps.map((s) => (
                <li key={s.title}>
                  {s.title} ({s.minutes} min)
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <h3>What to ask</h3>
      <ul>
        {view.ask.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
      <p>
        {view.practice}{' '}
        <Link className="ap-link-target" href="/interviews/practice">
          Open practice
        </Link>
      </p>
      {view.notes.map((n) => (
        <p key={n}>{n}</p>
      ))}
    </>
  );
}

/**
 * T-845: what kind of interview this is, what to expect, what is judged, a plan fitted to the days
 * left, what to ask, and (for a recorded, AI or automatic step) the person's rights. The kind is a
 * guess from the invitation until the person chooses; they can always change it.
 */
export function KindSection({ item, now }: { item: InterviewItem; now: Date }) {
  const view = kindViewOf(item, now);
  return (
    <Section id="kind-section" title={view === null ? 'What kind of interview is it?' : view.label}>
      {view === null ? (
        <p>We could not tell from the invitation. Pick the kind to get a plan for it.</p>
      ) : (
        <PackText view={view} />
      )}
      <ActionForm
        action={interviewAction}
        submitLabel="Save the kind"
        variant="secondary"
        pendingText="Saving…"
      >
        <input type="hidden" name="itemId" value={item.id} />
        <input type="hidden" name="action" value="kind" />
        <label htmlFor="kind">Kind of interview</label>
        <select
          className="ap-select"
          id="kind"
          name="kind"
          defaultValue={view?.kind ?? ''}
          required
        >
          <option value="" disabled>
            Choose one
          </option>
          {KIND_CHOICES.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </ActionForm>
    </Section>
  );
}
