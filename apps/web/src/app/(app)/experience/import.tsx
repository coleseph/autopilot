import type { ResumeImport } from '@autopilot/contracts';
import { Button } from '@autopilot/ui';
import Link from 'next/link';
import {
  importErrorText,
  importSummary,
  isInProgress,
  progressSteps,
} from '../../../lib/resume-import-view.js';
import { importResumeAction } from './actions.js';

/** The upload form. The server holds the bytes (4 MB at most); the browser never sees a storage URL. */
export function ImportForm() {
  return (
    <form action={importResumeAction} noValidate>
      <p>
        <label htmlFor="resume-file">Resume (PDF or Word, 4 MB or less)</label>
        <br />
        <input id="resume-file" name="resume" type="file" accept=".pdf,.docx" required />
      </p>
      <Button type="submit">Import resume</Button>
    </form>
  );
}

/** Progress while the import runs; the result and next step when it ends. Counts only, no resume text. */
export function ImportStatus({ imp }: { imp: ResumeImport }) {
  const running = isInProgress(imp.status);
  return (
    <section aria-labelledby="import-heading">
      <h2 id="import-heading">Resume import</h2>
      {running ? (
        <>
          <p role="status">
            Importing your resume. This usually takes under a minute. Use &ldquo;Check again&rdquo;
            to see where it is.
          </p>
          <ol aria-label="Import progress">
            {progressSteps(imp.status).map((s) => (
              <li key={s.label} aria-current={s.state === 'current' ? 'step' : undefined}>
                {s.label}
                {s.state === 'done' ? ' (done)' : s.state === 'current' ? ' (now)' : ''}
              </li>
            ))}
          </ol>
          <p>
            <Link
              href={`/experience?import=${imp.id}`}
              className="ap-button"
              data-variant="secondary"
              data-size="sm"
            >
              Check again
            </Link>
          </p>
        </>
      ) : imp.status === 'failed' ? (
        <p role="alert">{importErrorText(imp.errorCode)}</p>
      ) : (
        <>
          <p role="status">Your resume was imported.</p>
          {importSummary(imp).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>
            New facts are marked below. Autopilot will not use one until you verify it.{' '}
            <Link href="/experience">Close</Link>
          </p>
        </>
      )}
    </section>
  );
}
