import { Button, ErrorState } from '@autopilot/ui';
import { keptUntil, noteFailureText } from '@autopilot/app-client/experience';
import type { ExperienceNote } from '@autopilot/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { TurnOnAi } from '../../../../components/turn-on-ai.js';
import { loadCurrentNote } from '../../../../lib/experience-notes-api.js';
import { getSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { deleteNoteAction } from './actions.js';
import { AnswerForm, ConfirmForm, StartForm } from './forms.js';

export const metadata: Metadata = { title: 'What have you done' };
export const dynamic = 'force-dynamic';

function DeleteDraft({ note }: { note: ExperienceNote }) {
  return (
    <form action={deleteNoteAction}>
      <input type="hidden" name="noteId" value={note.id} />
      <p>
        {keptUntil(note.expiresAt)}.{' '}
        <Button type="submit" variant="secondary">
          Delete this draft
        </Button>
      </p>
    </form>
  );
}

const BY_HAND = (
  <p>
    <Link href="/experience#add-heading">Write it by hand instead</Link>
  </p>
);

function Draft({ note }: { note: ExperienceNote }) {
  if (note.status === 'reading')
    return (
      <>
        <p role="status">Reading what you wrote. This usually takes a few seconds.</p>
        <p>
          <Link
            href="/experience/start"
            className="ap-button"
            data-variant="secondary"
            data-size="sm"
          >
            Check again
          </Link>
        </p>
        <DeleteDraft note={note} />
      </>
    );
  if (note.status === 'question')
    return (
      <>
        <AnswerForm note={note} />
        <DeleteDraft note={note} />
      </>
    );
  if (note.status === 'failed')
    return (
      <>
        <p role="alert">{noteFailureText(note.errorCode, 'unavailable')}</p>
        {BY_HAND}
        <DeleteDraft note={note} />
      </>
    );
  return (
    <>
      <p>Applications use only what you leave here. Nothing is added or made bigger.</p>
      <ConfirmForm note={note} />
      <DeleteDraft note={note} />
    </>
  );
}

export default async function StartPage() {
  const res = await loadCurrentNote(await serverDeps());
  const aiAllowed = (await getSession())?.aiAllowed === true;
  if (!res.ok)
    return (
      <>
        <h1>What have you done that you could talk about?</h1>
        <ErrorState
          title="Could not load your note"
          description={noteFailureText(res.code, res.reason)}
        />
      </>
    );
  const note = res.value;
  return (
    <>
      <h1>
        {note?.status === 'ready' ? (
          <>Here is what I will write from</>
        ) : (
          'What have you done that you could talk about?'
        )}
      </h1>
      {note === null ? (
        <>
          <p>
            It does not have to be a job. I keep its true name: a class project stays a class
            project.
          </p>
          {aiAllowed ? (
            <StartForm />
          ) : (
            <TurnOnAi what="Reading what you write needs AI. You can still write it by hand." />
          )}
          {BY_HAND}
        </>
      ) : (
        <Draft note={note} />
      )}
    </>
  );
}
