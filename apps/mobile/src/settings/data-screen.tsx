/**
 * Settings > Your data on the phone (T-932): request an export and see its status, and start or
 * cancel account deletion with the 7-day grace, without leaving the app (Apple guideline 5.1.1(v)).
 * Every mutation runs through the shared step-up prompt; the API decides when one is needed.
 * Wording, rules and calls come from app-client, so the deletion date reads as it does on web.
 */
import { useState } from 'react';
import {
  DATA_FAILURE_TEXT,
  DELETE_CONFIRM_WORD,
  EXPORT_STATUS_TEXT,
  cancelDeletion,
  canRequestExport,
  deletionSentence,
  isDeleteConfirmed,
  isScheduled,
  loadData,
  requestExport,
  requestDeletion,
  type DataPageData,
  type DeletionStatus,
  type ExportStatus,
} from '@autopilot/app-client/privacy';
import type { Call, Outcome } from '@autopilot/app-client';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { useStepUp } from '../session/step-up/prompt';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Page,
  PageHeader,
  Section,
  Text,
} from '../ui';
import { DATA_COPY } from './copy';
import { WriteNotice } from './write-notice';

export const DATA_SCREEN = '/more/settings/data';

type Action = 'export' | 'delete' | 'cancel';

const LABEL: Readonly<Record<Action, string>> = {
  export: DATA_COPY.exportLabel,
  delete: DATA_COPY.deleteLabel,
  cancel: DATA_COPY.cancelLabel,
};

function send(action: Action, c: Call): Promise<Outcome<ExportStatus | DeletionStatus>> {
  if (action === 'export') return requestExport(c);
  return action === 'delete' ? requestDeletion(c) : cancelDeletion(c);
}

/** The same date format web prints next to an export (UTC). */
const when = (iso: string) => new Date(iso).toUTCString();

function ExportSection({
  latest,
  busy,
  onRequest,
}: {
  readonly latest: ExportStatus | null;
  readonly busy: boolean;
  readonly onRequest: () => void;
}) {
  return (
    <Section title={DATA_COPY.exportHeading} description={DATA_COPY.exportIntro}>
      {latest === null ? null : (
        <Card>
          <Badge tone="info">{EXPORT_STATUS_TEXT[latest.status]}</Badge>
          <Text>
            Asked for {when(latest.requestedAt)}
            {latest.expiresAt === null ? '' : `, available until ${when(latest.expiresAt)}`}
          </Text>
          {latest.status === 'ready' ? (
            <Text color="textMuted">{DATA_COPY.downloadLater}</Text>
          ) : null}
        </Card>
      )}
      {canRequestExport(latest) ? (
        <Button disabled={busy} onPress={onRequest}>
          {DATA_COPY.exportLabel}
        </Button>
      ) : null}
    </Section>
  );
}

function DeleteForm({ busy, onDelete }: { readonly busy: boolean; readonly onDelete: () => void }) {
  const [typed, setTyped] = useState('');
  return (
    <Card>
      <Text>{DATA_COPY.deleteIntro}</Text>
      <Field label={`Type ${DELETE_CONFIRM_WORD} to confirm`} required>
        <Input
          value={typed}
          onChangeText={setTyped}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          testID="delete-confirm"
        />
      </Field>
      <Button variant="danger" disabled={busy || !isDeleteConfirmed(typed)} onPress={onDelete}>
        {DATA_COPY.deleteLabel}
      </Button>
    </Card>
  );
}

function DeletionSection({
  deletion,
  busy,
  onAct,
}: {
  readonly deletion: DeletionStatus;
  readonly busy: boolean;
  readonly onAct: (a: Action) => void;
}) {
  const canStart = deletion.status === 'none' || deletion.status === 'cancelled';
  return (
    <Section title={DATA_COPY.deleteHeading}>
      <Text accessibilityLiveRegion="polite" testID="deletion-sentence">
        {deletionSentence(deletion)}
      </Text>
      {isScheduled(deletion) ? (
        <Button
          disabled={busy}
          onPress={() => {
            onAct('cancel');
          }}
        >
          {DATA_COPY.cancelLabel}
        </Button>
      ) : null}
      {canStart ? (
        <DeleteForm
          busy={busy}
          onDelete={() => {
            onAct('delete');
          }}
        />
      ) : null}
    </Section>
  );
}

export function DataScreen() {
  const stepUp = useStepUp();
  const query = useQuery<DataPageData>(keyOf('privacy.dataPage'), loadData);
  const write = useWrite<Action, ExportStatus | DeletionStatus>((call, action, ctx) =>
    stepUp.perform(
      {
        label: LABEL[action],
        run: (grant) => send(action, grant === undefined ? call : ctx.callWith(grant)),
      },
      DATA_SCREEN,
    ),
  );
  const act = (action: Action) => {
    void write.run(action).then((out) => {
      if (out?.ok === true) query.refresh();
    });
  };
  const busy = write.state.status === 'pending';
  const s = query.state;
  return (
    <Page>
      <PageHeader title={DATA_COPY.title} description={DATA_COPY.intro} />
      <WriteNotice state={write.state} text={DATA_FAILURE_TEXT} />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title={DATA_COPY.loadFailed}
          description={DATA_FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' ? (
        <>
          <ExportSection
            latest={s.data.export}
            busy={busy}
            onRequest={() => {
              act('export');
            }}
          />
          <DeletionSection deletion={s.data.deletion} busy={busy} onAct={act} />
        </>
      ) : null}
    </Page>
  );
}
