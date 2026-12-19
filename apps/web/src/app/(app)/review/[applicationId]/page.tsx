import { Badge, Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReviewUnavailableError, getReviewSource } from '../../../../review/source.js';
import {
  MAX_BULLET_CHARS,
  buildReviewView,
  type BulletView,
  type ReviewView,
} from '../../../../review/view.js';
import { approveAction, approveCoverAction, editBulletAction, skipAction } from './actions.js';

export const metadata: Metadata = { title: 'Review application' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ applicationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

const NOTICE: Readonly<Record<string, string>> = {
  saved: 'Saved. Your edit passed the source check.',
  cover_approved: 'Cover letter approved. Later letters for this profile will not ask again.',
  approved: 'Approved. It will open in the extension for you to submit.',
  skipped: 'Skipped. You can find it again under Applications.',
};
const ERROR: Readonly<Record<string, string>> = {
  not_found: 'That application could not be found.',
  not_ready: 'This application is not ready to approve yet.',
  edit: 'That edit was not saved. A line must stay backed by your own facts.',
};

function Banner({ q }: { q: Record<string, string | string[] | undefined> }) {
  const error = one(q.error);
  const notice = one(q.notice);
  if (error !== undefined) {
    return <p role="alert">{Object.hasOwn(ERROR, error) ? ERROR[error] : ERROR.not_found}</p>;
  }
  if (notice !== undefined && Object.hasOwn(NOTICE, notice)) {
    return <p role="status">{NOTICE[notice]}</p>;
  }
  return null;
}

function Bullet({
  applicationId,
  bullet,
  failedAt,
}: {
  applicationId: string;
  bullet: BulletView;
  failedAt: boolean;
}) {
  const inputId = `edit-${bullet.path.replace(/[^a-z0-9]/gi, '-')}`;
  return (
    <li>
      <p>{bullet.text}</p>
      {bullet.issues.length > 0 ? (
        <ul aria-label="Problems with this line">
          {bullet.issues.map((i) => (
            <li key={i.code}>
              <Badge tone="attention">{i.severity === 'block' ? 'Fix needed' : 'Check'}</Badge>{' '}
              {i.text}
            </li>
          ))}
        </ul>
      ) : null}
      <details>
        <summary>Source facts ({bullet.sources.length})</summary>
        <ul>
          {bullet.sources.map((s) => (
            <li key={s.id}>{s.text}</li>
          ))}
        </ul>
      </details>
      <details open={failedAt}>
        <summary>Edit this line</summary>
        <form action={editBulletAction}>
          <input type="hidden" name="applicationId" value={applicationId} />
          <input type="hidden" name="path" value={bullet.path} />
          <label htmlFor={inputId}>Text</label>
          <textarea
            id={inputId}
            name="text"
            defaultValue={bullet.text}
            maxLength={MAX_BULLET_CHARS}
            rows={3}
          />
          <Button type="submit" variant="secondary">
            Check and save
          </Button>
        </form>
      </details>
    </li>
  );
}

function ReviewBody({
  view,
  q,
}: {
  view: ReviewView;
  q: Record<string, string | string[] | undefined>;
}) {
  const failedPath = one(q.error) === 'edit' ? one(q.at) : undefined;
  return (
    <>
      <h1>{view.heading}</h1>
      <Banner q={q} />
      <div className="ap-review">
        <section aria-labelledby="posting-h">
          <h2 id="posting-h">What the posting asks for</h2>
          <ul>
            {view.requirements.map((r) => (
              <li key={r.text}>
                {r.text}{' '}
                <Badge tone={r.covered ? 'neutral' : 'attention'}>
                  {r.covered ? 'Covered' : 'Not covered'}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="resume-h">
          <h2 id="resume-h">Your tailored resume</h2>
          <p>Open &quot;Source facts&quot; under any line to see what backs it.</p>
          {view.summary ? (
            <ul>
              <Bullet
                applicationId={view.applicationId}
                bullet={view.summary}
                failedAt={failedPath === view.summary.path}
              />
            </ul>
          ) : null}
          {view.sections.map((s) => (
            <Card key={s.heading + s.period}>
              <h3>{s.heading}</h3>
              <p>{s.period}</p>
              <ul>
                {s.bullets.map((b) => (
                  <Bullet
                    key={b.path}
                    applicationId={view.applicationId}
                    bullet={b}
                    failedAt={failedPath === b.path}
                  />
                ))}
              </ul>
            </Card>
          ))}
          {view.skills.length > 0 ? <p>Skills: {view.skills.join(', ')}</p> : null}
        </section>
      </div>
      {view.coverLetter ? (
        <section aria-labelledby="cover-h">
          <h2 id="cover-h">Cover letter</h2>
          <p>{view.coverLetter.text}</p>
          <details>
            <summary>Source facts ({view.coverLetter.sources.length})</summary>
            <ul>
              {view.coverLetter.sources.map((s) => (
                <li key={s.id}>{s.text}</li>
              ))}
            </ul>
          </details>
          {view.coverLetter.firstApprovalPending ? (
            <form action={approveCoverAction}>
              <p>
                This is the first cover letter for this profile. Read it and approve it before
                anything is sent.
              </p>
              <input type="hidden" name="applicationId" value={view.applicationId} />
              <Button type="submit" variant="secondary">
                Approve this cover letter
              </Button>
            </form>
          ) : null}
        </section>
      ) : null}
      <section aria-labelledby="answers-h">
        <h2 id="answers-h">Application answers</h2>
        <table>
          <caption>Every answer and where it came from</caption>
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">Answer</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {view.answers.map((a) => (
              <tr key={a.fieldLabel}>
                <th scope="row">{a.fieldLabel}</th>
                <td>{a.display}</td>
                <td>
                  <Badge tone={a.needsYou ? 'attention' : 'neutral'}>{a.sourceLabel}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section aria-labelledby="decide-h">
        <h2 id="decide-h">Decide</h2>
        {view.approveBlocker !== null ? <p>{view.approveBlocker}</p> : null}
        <form action={approveAction}>
          <input type="hidden" name="applicationId" value={view.applicationId} />
          <Button type="submit" disabled={!view.canApprove}>
            Approve and open in extension
          </Button>
        </form>
        <form action={skipAction}>
          <input type="hidden" name="applicationId" value={view.applicationId} />
          <Button type="submit" variant="secondary">
            Skip
          </Button>
        </form>
      </section>
    </>
  );
}

export default async function ReviewPage({ params, searchParams }: Props) {
  const { applicationId } = await params;
  if (!UUID.test(applicationId)) notFound();
  const q = await searchParams;
  try {
    const data = await getReviewSource().load(applicationId);
    if (!data) notFound();
    return <ReviewBody view={buildReviewView(data)} q={q} />;
  } catch (err) {
    if (!(err instanceof ReviewUnavailableError)) throw err;
    return (
      <>
        <h1>Review application</h1>
        <ErrorState
          title="Review is not available yet"
          description="This screen is not connected to your applications yet. Nothing was changed."
        />
      </>
    );
  }
}
