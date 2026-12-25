/**
 * Resume import on the phone (T-922 part 3): choose a PDF or Word file with the system picker,
 * send it straight to the signed upload with progress, wait for the scan, then follow the import
 * until its facts are in the bank for review. The file work is in security/resume-upload.ts; this
 * file is the flow and the words.
 *
 * The upload runs as one write that is never aborted, so leaving the screen or backgrounding the
 * app does not lose it. What survives a restart is the server's `latestImportId`, which the bank
 * returns: an import still reading is picked up again from there.
 */
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  importErrorText,
  importSummary,
  isInProgress,
  loadImport,
  progressSteps,
  startImport,
  type ImportStart,
} from '@autopilot/app-client/experience';
import { experienceImportsGet } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite } from '../data';
import {
  pickResume,
  resumePut,
  type PickedResume,
  type ResumeUploadDeps,
} from '../security/resume-upload';
import { Button, Card, Spinner, Stack, Text, useTheme } from '../ui';

const POLL_MS = 2_000;
/** About ten minutes of reading; after that the screen stops asking and says to check back. */
const POLL_LIMIT = 300;

export type ImportView =
  | { readonly phase: 'idle' }
  | { readonly phase: 'refused'; readonly reason: 'type' | 'size' | 'empty' }
  | { readonly phase: 'sending'; readonly sent: number; readonly total: number }
  | { readonly phase: 'following'; readonly importId: string; readonly recovered?: true }
  | { readonly phase: 'not_clean' }
  | { readonly phase: 'still_checking' }
  | { readonly phase: 'failed' };

const REFUSED_TEXT = {
  type: 'That file type cannot be imported. Choose a PDF or a Word document.',
  size: 'That file is larger than 4 MB. Choose a smaller one.',
  empty: 'That file is empty. Choose another one.',
} as const;

/** The upload and the flow state, with one write that runs to its end. */
export function useResumeImport(deps: ResumeUploadDeps, startingId: string | null) {
  const [view, setView] = useState<ImportView>(
    startingId === null
      ? { phase: 'idle' }
      : { phase: 'following', importId: startingId, recovered: true },
  );
  const progress = useRef({ sent: 0, total: 0 });
  const write = useWrite((call, file: PickedResume) =>
    startImport(call, file.meta, {
      put: resumePut(file, deps, (sent, total) => {
        progress.current = { sent, total };
        setView({ phase: 'sending', sent, total });
      }),
      clock: { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
    }),
  );
  const choose = async () => {
    const picked = await pickResume(deps);
    if (picked.status === 'cancelled') return;
    if (picked.status === 'refused') {
      setView({ phase: 'refused', reason: picked.reason });
      return;
    }
    setView({ phase: 'sending', sent: 0, total: picked.file.meta.sizeBytes });
    const out = await write.run(picked.file);
    if (out === undefined) return;
    setView(out.ok ? afterStart(out.value) : { phase: 'failed' });
  };
  return { view, choose, write };
}

function afterStart(start: ImportStart): ImportView {
  if (start.status === 'started') return { phase: 'following', importId: start.importId };
  return start.status === 'not_clean' ? { phase: 'not_clean' } : { phase: 'still_checking' };
}

function Bar({ fraction }: { readonly fraction: number }) {
  const { colors } = useTheme();
  const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: pct }}
      testID="import-progress"
      style={{ height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden' }}
    >
      <View style={{ width: `${String(pct)}%`, height: 8, backgroundColor: colors.primary }} />
    </View>
  );
}

/** Follows one import by asking for it every few seconds until it stops reading. */
function Following({
  importId,
  recovered,
  onFinished,
}: {
  readonly importId: string;
  /** Picked up from the server after a restart: shown only while it is still reading. */
  readonly recovered: boolean;
  readonly onFinished: () => void;
}) {
  const query = useQuery(keyOf(experienceImportsGet.id, { importId }), (call) =>
    loadImport(call, importId),
  );
  const asked = useRef(0);
  const status = query.state.status === 'ready' ? query.state.data.status : null;
  const reading = status === null || isInProgress(status);
  useEffect(() => {
    if (!reading || asked.current >= POLL_LIMIT) return undefined;
    const t = setTimeout(() => {
      asked.current += 1;
      query.refresh();
    }, POLL_MS);
    return () => {
      clearTimeout(t);
    };
  });
  const finished = useRef(false);
  useEffect(() => {
    if (status === null || isInProgress(status) || finished.current) return;
    finished.current = true;
    onFinished();
  });
  if (query.state.status !== 'ready') return <Spinner />;
  const imp = query.state.data;
  if (recovered && !isInProgress(imp.status)) return null;
  if (imp.status === 'failed')
    return <Text testID="import-failed">{importErrorText(imp.errorCode)}</Text>;
  if (isInProgress(imp.status)) return <Steps status={imp.status} />;
  return (
    <Stack gap="2" testID="import-done">
      {importSummary(imp).map((line) => (
        <Text key={line}>{line}</Text>
      ))}
    </Stack>
  );
}

function Steps({ status }: { readonly status: Parameters<typeof progressSteps>[0] }) {
  return (
    <Stack gap="2" testID="import-steps" accessibilityLiveRegion="polite">
      {progressSteps(status).map((s) => (
        <Text
          key={s.label}
          color={s.state === 'todo' ? 'textMuted' : 'text'}
          bold={s.state === 'current'}
        >
          {`${s.state === 'done' ? 'Done: ' : s.state === 'current' ? 'Now: ' : ''}${s.label}`}
        </Text>
      ))}
    </Stack>
  );
}

function Status({
  view,
  onFinished,
}: {
  readonly view: ImportView;
  readonly onFinished: () => void;
}) {
  switch (view.phase) {
    case 'idle':
      return null;
    case 'refused':
      return <Text testID="import-refused">{REFUSED_TEXT[view.reason]}</Text>;
    case 'sending':
      return (
        <Stack gap="2" accessibilityLiveRegion="polite">
          <Text>
            {view.total > 0 && view.sent >= view.total
              ? 'Checking the file'
              : 'Sending your resume'}
          </Text>
          <Bar fraction={view.total > 0 ? view.sent / view.total : 0} />
        </Stack>
      );
    case 'following':
      return (
        <Following
          importId={view.importId}
          recovered={view.recovered === true}
          onFinished={onFinished}
        />
      );
    case 'not_clean':
      return (
        <Text testID="import-not-clean">
          That file did not pass our safety check, so it was not imported. Try another copy.
        </Text>
      );
    case 'still_checking':
      return (
        <Text testID="import-still-checking">
          The safety check is taking longer than usual. Try again in a few minutes.
        </Text>
      );
    case 'failed':
      return (
        <Text testID="import-send-failed">
          The upload did not finish. Nothing was added. Check your connection and try again.
        </Text>
      );
  }
}

export function ImportSection({
  deps,
  latestImportId,
  onFinished,
}: {
  readonly deps: ResumeUploadDeps;
  /** The server's latest import, so a restart picks up one that is still reading. */
  readonly latestImportId: string | null;
  readonly onFinished: () => void;
}) {
  const { view, choose, write } = useResumeImport(deps, latestImportId);
  const busy = write.state.status === 'pending';
  return (
    <Card>
      <Stack gap="3">
        <Text bold accessibilityRole="header">
          Import a resume
        </Text>
        <Text color="textMuted">
          Choose a PDF or Word file from Files, iCloud Drive or Google Drive. Facts we find are
          added for your review. The copy on this phone is deleted when it is sent.
        </Text>
        <Button testID="experience-import-pick" disabled={busy} onPress={() => void choose()}>
          {busy ? 'Importing' : 'Choose a file'}
        </Button>
        <Status view={view} onFinished={onFinished} />
      </Stack>
    </Card>
  );
}
