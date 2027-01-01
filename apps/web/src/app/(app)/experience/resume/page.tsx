import { dateRange, KIND_HEADINGS, resumeFailureText } from '@autopilot/app-client/experience';
import type { FirstResume } from '@autopilot/contracts';
import { ActionForm, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadFirstResume } from '../../../../lib/experience-notes-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { downloadFirstResumeAction } from './actions.js';

export const metadata: Metadata = { title: 'Your first resume' };
export const dynamic = 'force-dynamic';

/** Printed under these headings, in this order (D7); a heading with no entry is not shown. */
const HEADING = Object.fromEntries(KIND_HEADINGS.map((h) => [h.value, h.text]));
/** A stored date has no precision here: January 1 is a year, any other first of a month is that month. */
const point = (d: string | null) =>
  d === null
    ? null
    : { date: d, precision: d.endsWith('-01-01') ? ('year' as const) : ('month' as const) };
const ORDER = ['role', 'project', 'volunteer', 'education'] as const;

type Section = FirstResume['sections'][number];

function Entry({ s }: { s: Section }) {
  const when = dateRange({
    start: point(s.startDate),
    end: point(s.endDate),
    isCurrent: s.isCurrent,
  });
  return (
    <article>
      <h3>{s.title}</h3>
      <p>{[s.employer, when].filter((x) => x !== null && x !== '').join(', ')}</p>
      <ul>
        {s.lines.map((l) => (
          <li key={l.factId}>{l.text}</li>
        ))}
      </ul>
    </article>
  );
}

function Downloads() {
  return (
    <section aria-labelledby="h-download">
      <h2 id="h-download">Download</h2>
      {(
        [
          ['pdf', 'Download PDF', 'Preparing PDF…'],
          ['docx', 'Download Word file', 'Preparing Word file…'],
        ] as const
      ).map(([format, label, pending]) => (
        <ActionForm
          key={format}
          action={downloadFirstResumeAction}
          submitLabel={label}
          variant="secondary"
          pendingText={pending}
        >
          <input type="hidden" name="format" value={format} />
        </ActionForm>
      ))}
    </section>
  );
}

function Sections({ sections }: { sections: Section[] }) {
  return ORDER.map((kind) => {
    const here = sections.filter((s) => s.kind === kind);
    return here.length === 0 ? null : (
      <section key={kind} aria-labelledby={`h-${kind}`}>
        <h2 id={`h-${kind}`}>{HEADING[kind]}</h2>
        {here.map((s) => (
          <Entry key={s.itemId} s={s} />
        ))}
      </section>
    );
  });
}

export default async function FirstResumePage() {
  const res = await loadFirstResume(await serverDeps());
  if (!res.ok)
    return (
      <>
        <h1>Your first resume</h1>
        <ErrorState
          title="Could not make your resume"
          description={resumeFailureText(res.code, res.reason)}
        />
      </>
    );
  const { sections, skills, leftOut } = res.value;
  if (sections.length === 0)
    return (
      <>
        <h1>Your first resume</h1>
        <p role="status">{resumeFailureText('no_confirmed_facts', 'unavailable')}</p>
        <p>
          <Link href="/experience/start">Tell us what you have done</Link>
        </p>
      </>
    );
  return (
    <>
      <h1>Your first resume</h1>
      <p>Every line is one you confirmed, in your own words.</p>
      <Sections sections={sections} />
      {skills.length === 0 ? null : (
        <section aria-labelledby="h-skills">
          <h2 id="h-skills">Skills</h2>
          <p>{skills.join(', ')}</p>
        </section>
      )}
      {leftOut.length === 0 ? null : (
        <p role="status">
          {leftOut.length === 1 ? 'One line was' : `${String(leftOut.length)} lines were`} left out
          because they did not pass our checks. <Link href="/experience">Review your lines</Link>
        </p>
      )}
      <Downloads />
    </>
  );
}
