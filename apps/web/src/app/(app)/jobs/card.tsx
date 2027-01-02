/** T-852: one job card. The facts come first, in a fixed order, then why it fits and the actions. */
import type { QueueItem, ShelfItem } from '@autopilot/contracts';
import { ActionForm, Badge, Card, Select, Stack, Textarea, VisuallyHidden } from '@autopilot/ui';
import {
  canAdd,
  factLines,
  formLine,
  companyLine,
  GHOST_TEXT,
  ghostDetail,
  ghostLevel,
  knockoutLines,
  sendSentence,
  POSTING_REPORT_NOTE_MAX,
  REPORT_OPTIONS,
  SKIP_OPTIONS,
} from '@autopilot/app-client/jobs';
import { acceptAction, reportAction, saveAction, skipAction, unskipAction } from './actions.js';

type Common = Pick<
  ShelfItem,
  | 'title'
  | 'company'
  | 'companyConfirmed'
  | 'location'
  | 'workStyle'
  | 'pay'
  | 'workType'
  | 'url'
  | 'reason'
  | 'gap'
  | 'ageDays'
>;

const name = (job: Common) => (job.company === null ? job.title : `${job.title} at ${job.company}`);

/** The facts of one job, in the fixed order; also the first jobs on onboarding (T-853 D3). */
export function Facts({ job }: { job: Common }) {
  return (
    <>
      <h3>{name(job)}</h3>
      <dl>
        {factLines(job).map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt> <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {companyLine(job) === null ? null : <p>{companyLine(job)}</p>}
      {job.reason === null ? null : <p>{job.reason}</p>}
      {job.gap === null ? null : <p>Biggest gap: {job.gap}</p>}
      {job.url === null ? null : (
        <p>
          <a className="ap-link-target" href={job.url} rel="noopener noreferrer" target="_blank">
            See the original posting<VisuallyHidden> for {name(job)}</VisuallyHidden>
          </a>
        </p>
      )}
    </>
  );
}

function SaveButton({ matchId, saved }: { matchId: string; saved: boolean }) {
  return (
    <ActionForm
      action={saveAction}
      submitLabel={saved ? 'Remove from saved' : 'Save for later'}
      variant="secondary"
      pendingText="Saving…"
    >
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="saved" value={saved ? 'false' : 'true'} />
    </ActionForm>
  );
}

function QueueActions({ item }: { item: QueueItem }) {
  return (
    <Stack gap="3">
      {canAdd(item) ? (
        <ActionForm
          action={acceptAction}
          submitLabel="Add to my applications"
          pendingText="Adding…"
        >
          <input type="hidden" name="matchId" value={item.matchId} />
        </ActionForm>
      ) : null}
      <SaveButton matchId={item.matchId} saved={item.savedAt !== null} />
      <ActionForm
        action={skipAction}
        submitLabel="Skip"
        variant="secondary"
        pendingText="Skipping…"
      >
        <input type="hidden" name="matchId" value={item.matchId} />
        <label>
          Skip because{' '}
          <Select name="reason" defaultValue="not_interested">
            {SKIP_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </label>
      </ActionForm>
      <details>
        <summary>Report this posting</summary>
        <ActionForm
          action={reportAction}
          submitLabel="Report and hide"
          variant="danger"
          pendingText="Reporting…"
        >
          <input type="hidden" name="jobId" value={item.jobId} />
          <label>
            Why{' '}
            <Select name="reason" defaultValue="scam">
              {REPORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Anything we should know (optional)
            <Textarea name="note" rows={2} maxLength={POSTING_REPORT_NOTE_MAX} />
          </label>
        </ActionForm>
      </details>
    </Stack>
  );
}

export function QueueCard({ item }: { item: QueueItem }) {
  const ghost = ghostLevel(item.ghostScore);
  return (
    <li>
      <Card>
        <Facts job={item} />
        <p>
          Fit {String(Math.round(item.fit))} out of 100. Application strength{' '}
          {String(Math.round(item.strength.score))}.
        </p>
        <p>{sendSentence(item)}</p>
        {formLine(item) === null ? null : <p>{formLine(item)}</p>}
        {item.knockouts.length === 0 ? null : (
          <div>
            <p>This posting says:</p>
            <ul>
              {knockoutLines(item).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {ghost === 'none' ? null : (
          <p>
            <Badge>{GHOST_TEXT[ghost]}</Badge> {ghostDetail(item.ghostReasons)}
          </p>
        )}
        <QueueActions item={item} />
      </Card>
    </li>
  );
}

export function ShelfCard({ item, view }: { item: ShelfItem; view: 'saved' | 'skipped' }) {
  return (
    <li>
      <Card>
        <Facts job={item} />
        {item.fit === null ? (
          <p>This job no longer matches your profile’s filters.</p>
        ) : (
          <p>Fit {String(Math.round(item.fit))} out of 100.</p>
        )}
        {view === 'saved' ? (
          <Stack gap="3">
            {item.fit === null ? null : (
              <ActionForm
                action={acceptAction}
                submitLabel="Add to my applications"
                pendingText="Adding…"
              >
                <input type="hidden" name="matchId" value={item.matchId} />
              </ActionForm>
            )}
            <SaveButton matchId={item.matchId} saved />
          </Stack>
        ) : (
          <ActionForm action={unskipAction} submitLabel="Bring back" pendingText="Bringing back…">
            <input type="hidden" name="matchId" value={item.matchId} />
          </ActionForm>
        )}
      </Card>
    </li>
  );
}
