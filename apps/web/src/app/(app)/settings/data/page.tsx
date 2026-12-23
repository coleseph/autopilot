import { Badge, Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { StepUpPrompt } from '../../../../components/step-up-prompt.js';
import { loadData, type DataPageData } from '../../../../lib/privacy-api.js';
import {
  DATA_FAILURE_TEXT,
  DATA_NOTICES,
  DELETE_CONFIRM_WORD,
  EXPORT_STATUS_TEXT,
  asDataStepUp,
  canDownload,
  canRequestExport,
  deletionSentence,
  isDataNotice,
  isScheduled,
  type DataStepUpAction,
} from '../../../../lib/privacy-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import type { FailureReason } from '../../../../lib/support-api.js';
import {
  cancelDeletionAction,
  deleteAction,
  downloadAction,
  exportAction,
  requestCodeAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Your data' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;
const when = (iso: string) => new Date(iso).toUTCString();

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(DATA_FAILURE_TEXT, error)
      ? DATA_FAILURE_TEXT[error as FailureReason]
      : DATA_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  return isDataNotice(notice) ? <p role="status">{DATA_NOTICES[notice]}</p> : null;
}

const PROMPTS: Readonly<
  Record<
    DataStepUpAction,
    { intro: string; confirm: string; resume: (f: FormData) => Promise<void> }
  >
> = {
  export: {
    intro: 'Exporting your data needs a recent check that it is you.',
    confirm: 'Confirm and request my export',
    resume: exportAction,
  },
  download: {
    intro: 'Downloading your export needs a recent check that it is you.',
    confirm: 'Confirm and download',
    resume: downloadAction,
  },
  delete: {
    intro: 'Deleting your account needs a recent check that it is you.',
    confirm: 'Confirm and schedule deletion',
    resume: deleteAction,
  },
  cancel_delete: {
    intro: 'Cancelling deletion needs a recent check that it is you.',
    confirm: 'Confirm and cancel deletion',
    resume: cancelDeletionAction,
  },
};

function Prompt({
  data,
  action,
  challenge,
}: {
  data: DataPageData;
  action: DataStepUpAction;
  challenge: string | undefined;
}) {
  const p = PROMPTS[action];
  return (
    <StepUpPrompt
      title="Confirm it is you"
      intro={p.intro}
      action={action}
      challenge={challenge}
      requestCode={requestCodeAction}
      resume={p.resume}
      confirmLabel={p.confirm}
      danger={action === 'delete'}
    >
      {action === 'download' && data.export !== null ? (
        <input type="hidden" name="exportId" value={data.export.exportId} />
      ) : null}
      {action === 'delete' ? <DeleteWord /> : null}
    </StepUpPrompt>
  );
}

function DeleteWord() {
  return (
    <label>
      Type {DELETE_CONFIRM_WORD} to confirm <input name="confirm" autoComplete="off" required />
    </label>
  );
}

function Export({ data }: { data: DataPageData }) {
  const e = data.export;
  return (
    <section aria-labelledby="export-heading">
      <h2 id="export-heading">Export your data</h2>
      <p>
        Get a copy of what we hold about you. The archive is ready within a day and is deleted after
        a few days.
      </p>
      {e === null ? null : (
        <p>
          Last export: <Badge tone="info">{EXPORT_STATUS_TEXT[e.status]}</Badge> asked for{' '}
          <time dateTime={e.requestedAt}>{when(e.requestedAt)}</time>
          {e.expiresAt === null ? '' : `, available until ${when(e.expiresAt)}`}
        </p>
      )}
      {canRequestExport(e) ? (
        <form action={exportAction}>
          <Button type="submit">Request an export</Button>
        </form>
      ) : null}
      {canDownload(e) ? (
        <form action={downloadAction}>
          <input type="hidden" name="exportId" value={e.exportId} />
          <Button type="submit" variant="secondary">
            Download my export
          </Button>
        </form>
      ) : null}
    </section>
  );
}

function Deletion({ data }: { data: DataPageData }) {
  const d = data.deletion;
  return (
    <section aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete your account</h2>
      <p>{deletionSentence(d)}</p>
      {isScheduled(d) ? (
        <form action={cancelDeletionAction}>
          <Button type="submit">Cancel deletion</Button>
        </form>
      ) : d.status === 'none' || d.status === 'cancelled' ? (
        <Card>
          <p>
            Deleting your account removes your profile, answers, resumes and applications after a
            7-day grace period. You can cancel any time before it ends.
          </p>
          <form action={deleteAction}>
            <DeleteWord />
            <Button type="submit" variant="danger">
              Delete my account
            </Button>
          </form>
        </Card>
      ) : null}
    </section>
  );
}

export default async function DataPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadData(await serverDeps());
  const stepUp = asDataStepUp(one(q.stepup));
  return (
    <>
      <h1>Your data</h1>
      <p>Export what we hold about you, or delete your account.</p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {res.ok ? (
        <>
          {stepUp === undefined ? null : (
            <Prompt data={res.value} action={stepUp} challenge={one(q.challenge)} />
          )}
          <Export data={res.value} />
          <Deletion data={res.value} />
        </>
      ) : (
        <ErrorState
          title="Could not load your data settings"
          description={DATA_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
