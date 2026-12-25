/**
 * Inbox (T-926): the phone's Gmail connection. Every sentence comes from `@autopilot/app-client/inbox`
 * and `@autopilot/contracts`; nothing here decides what Autopilot does with mail. Reads go through
 * the data layer, writes through `useWrite` (one call per tap, blocked offline). Connecting shows
 * the full disclosure first, then hands off to the system browser (connect-flow.ts): the app never
 * holds a Google code or token. Undo says what happened to the application, as web does.
 */
import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import {
  INBOX_FAILURE_TEXT,
  INBOX_NOTICES,
  MODE_LABEL,
  activitySentence,
  canConnect,
  canDisconnect,
  canUndo,
  disconnectGmail,
  loadInbox,
  setMode,
  statusText,
  undoActivity,
  type GmailModeValue,
  type InboxData,
  type InboxNotice,
} from '@autopilot/app-client/inbox';
import type { FailureReason } from '@autopilot/app-client';
import { GMAIL_CONSENT_DISCLOSURE, USER_DATA_POLICY_URL } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite, type Query, type QueryState, type WriteState } from '../data';
import { OFFLINE_WRITE } from '../data/copy';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  PageHeader,
  RadioGroup,
  Stack,
  Text,
  space,
  useTheme,
} from '../ui';
import type { ConnectOutcome } from './connect-flow';

const KEY = keyOf('inbox.gmail_status');
const INTRO =
  'Connect Gmail so Autopilot can sort your job-search email. It only adds labels and archives, and every action can be undone.';
const MODES = (['dry_run', 'active'] as const).map((m) => ({ value: m, label: MODE_LABEL[m] }));

type ReadyState = Extract<QueryState<InboxData>, { status: 'ready' }>;
type Undone = 'reverted' | 'kept' | 'none';
const UNDONE_NOTICE: Readonly<Record<Undone, InboxNotice>> = {
  reverted: 'undone_application',
  kept: 'undone_kept',
  none: 'undone',
};

export interface InboxScreenProps {
  /** Runs the system-browser consent (connect-flow.ts). The screen never sees a URL or a code. */
  readonly connect: () => Promise<ConnectOutcome>;
  /** Opens a link in the system browser. */
  readonly openLink: (url: string) => void;
}

function Failure({
  reason,
  traceId,
  offline,
  onRetry,
}: {
  readonly reason: FailureReason;
  readonly traceId: string;
  readonly offline: boolean;
  readonly onRetry: () => void;
}) {
  const { colors } = useTheme();
  const kind = stateKindFor(reason, offline);
  return (
    <View testID="inbox-failed" style={{ flex: 1, backgroundColor: colors.bg }}>
      {kind === null ? (
        <Text accessibilityRole="alert" testID="inbox-error" style={{ padding: space.space4 }}>
          {INBOX_FAILURE_TEXT.signed_out}
        </Text>
      ) : (
        <StateView kind={kind} traceId={traceId} onRetry={onRetry} />
      )}
    </View>
  );
}

/** The disclosure Google requires immediately before consent, in full: it cannot be collapsed. */
function Disclosure({
  busy,
  blocked,
  onConnect,
  openLink,
}: {
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onConnect: () => void;
  readonly openLink: (url: string) => void;
}) {
  const d = GMAIL_CONSENT_DISCLOSURE;
  return (
    <Card testID="inbox-disclosure">
      <Stack gap="3">
        <Text variant="lg" bold accessibilityRole="header">
          {d.title}
        </Text>
        {d.points.map((p) => (
          <Text key={p}>{p}</Text>
        ))}
        <Text>{d.limitedUse}</Text>
        <Button
          variant="ghost"
          testID="inbox-policy-link"
          accessibilityRole="link"
          onPress={() => {
            openLink(USER_DATA_POLICY_URL);
          }}
        >
          Google API Services User Data Policy
        </Button>
        <Button testID="inbox-connect" pending={busy} disabled={blocked} onPress={onConnect}>
          Continue to Google
        </Button>
      </Stack>
    </Card>
  );
}

function Banners({
  notice,
  error,
  write,
}: {
  readonly notice: InboxNotice | null;
  readonly error: FailureReason | null;
  readonly write: readonly WriteState[];
}) {
  const failed = write.find((w) => w.status === 'failed' && !w.unknownOutcome);
  const reason = error ?? (failed?.status === 'failed' ? failed.reason : null);
  return (
    <>
      {notice === null ? null : (
        <Text accessibilityRole="alert" testID="inbox-notice">
          {INBOX_NOTICES[notice]}
        </Text>
      )}
      {reason === null ? null : (
        <Text accessibilityRole="alert" testID="inbox-write-error" color="danger">
          {INBOX_FAILURE_TEXT[reason]}
        </Text>
      )}
      {write.map((w, i) => (
        <WriteNote key={i} state={w} />
      ))}
    </>
  );
}

function Activity({
  data,
  busy,
  blocked,
  onUndo,
}: {
  readonly data: InboxData;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onUndo: (id: string) => void;
}) {
  const now = new Date();
  return (
    <Stack gap="2" testID="inbox-activity">
      <Text variant="lg" bold accessibilityRole="header">
        Recent activity
      </Text>
      {data.activity.length === 0 ? (
        <Text color="textMuted" testID="inbox-activity-empty">
          Nothing sorted yet. New job-search mail shows up here once it arrives.
        </Text>
      ) : (
        data.activity.map((a, n) => (
          <Card key={a.id} testID={`inbox-activity-${String(n)}`}>
            <Stack gap="2">
              <Text>{activitySentence(a)}</Text>
              <Text variant="sm" color="textMuted">
                {new Date(a.createdAt).toLocaleString()}
              </Text>
              {a.undoneAt === null ? null : <Badge tone="info">Undone</Badge>}
              {canUndo(a, now) ? (
                <Button
                  variant="secondary"
                  size="sm"
                  testID={`inbox-undo-${String(n)}`}
                  accessibilityLabel={`Undo: ${activitySentence(a)}`}
                  pending={busy}
                  disabled={blocked}
                  onPress={() => {
                    onUndo(a.id);
                  }}
                >
                  Undo
                </Button>
              ) : null}
            </Stack>
          </Card>
        ))
      )}
    </Stack>
  );
}

interface Actions {
  readonly notice: InboxNotice | null;
  readonly error: FailureReason | null;
  readonly connecting: boolean;
  readonly writes: readonly [WriteState, WriteState, WriteState];
  readonly connect: () => Promise<void>;
  readonly pickMode: (next: string) => Promise<void>;
  readonly undo: (id: string) => Promise<void>;
  readonly disconnect: () => Promise<void>;
}

/** The screen's four actions: each clears the last result, makes one call and reloads on success. */
function useActions(query: Query<InboxData>, runConnect: () => Promise<ConnectOutcome>): Actions {
  const modeW = useWrite<GmailModeValue, unknown>((call, m) => setMode(call, m));
  const undoW = useWrite<string, Undone>((call, id) => undoActivity(call, id));
  const goneW = useWrite<undefined, true>((call) => disconnectGmail(call));
  const [notice, setNotice] = useState<InboxNotice | null>(null);
  const [error, setError] = useState<FailureReason | null>(null);
  const [connecting, setConnecting] = useState(false);
  const done = (n: InboxNotice) => {
    setNotice(n);
    query.refresh();
  };
  const begin = () => {
    setNotice(null);
    setError(null);
  };
  return {
    notice,
    error,
    connecting,
    writes: [modeW.state, undoW.state, goneW.state],
    async connect() {
      begin();
      setConnecting(true);
      try {
        const out = await runConnect();
        if (out.kind === 'connected') done('connected');
        else if (out.kind === 'declined') done('declined');
        else if (out.kind === 'failed')
          setError(out.reason === 'bad_link' ? 'unavailable' : out.reason);
      } finally {
        setConnecting(false);
      }
    },
    async pickMode(next) {
      if (next !== 'dry_run' && next !== 'active') return;
      begin();
      if ((await modeW.run(next))?.ok === true) done('mode_saved');
    },
    async undo(id) {
      begin();
      const out = await undoW.run(id);
      if (out?.ok === true) done(UNDONE_NOTICE[out.value]);
    },
    async disconnect() {
      begin();
      const sure = await ConfirmDialog({
        title: 'Disconnect Gmail?',
        message: INBOX_NOTICES.disconnecting,
        confirmLabel: 'Disconnect',
        destructive: true,
      });
      if (sure && (await goneW.run(undefined))?.ok === true) done('disconnecting');
    },
  };
}

function Connected({
  data,
  actions,
  blocked,
}: {
  readonly data: InboxData;
  readonly actions: Actions;
  readonly blocked: boolean;
}) {
  return (
    <>
      <RadioGroup
        legend="What Autopilot does with your mail"
        options={MODES}
        value={data.status.mode ?? undefined}
        onChange={(m) => void actions.pickMode(m)}
      />
      <Activity
        data={data}
        busy={actions.writes[1].status === 'pending'}
        blocked={blocked}
        onUndo={(id) => void actions.undo(id)}
      />
    </>
  );
}

function Ready({
  data,
  state,
  query,
  props,
}: {
  readonly data: InboxData;
  readonly state: ReadyState;
  readonly query: Query<InboxData>;
  readonly props: InboxScreenProps;
}) {
  const { colors } = useTheme();
  const actions = useActions(query, props.connect);
  const blocked = state.old;
  const { status } = data;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="inbox-ready">
      {blocked ? (
        <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      <ScrollView
        contentContainerStyle={{ padding: space.space3, gap: space.space4 }}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <PageHeader title="Inbox" description={INTRO} />
        <Banners notice={actions.notice} error={actions.error} write={actions.writes} />
        {blocked ? <Text color="textMuted">{OFFLINE_WRITE}</Text> : null}
        <Card>
          <Stack gap="2">
            <Text variant="lg" bold accessibilityRole="header">
              Gmail
            </Text>
            <Text testID="inbox-status">{statusText(status)}</Text>
          </Stack>
        </Card>
        {canConnect(status) ? (
          <Disclosure
            busy={actions.connecting}
            blocked={blocked}
            onConnect={() => void actions.connect()}
            openLink={props.openLink}
          />
        ) : null}
        {status.connected ? <Connected data={data} actions={actions} blocked={blocked} /> : null}
        {canDisconnect(status) ? (
          <Button
            variant="danger"
            testID="inbox-disconnect"
            pending={actions.writes[2].status === 'pending'}
            disabled={blocked}
            onPress={() => void actions.disconnect()}
          >
            Disconnect Gmail
          </Button>
        ) : null}
      </ScrollView>
    </View>
  );
}

export function InboxScreen(props: InboxScreenProps) {
  const { colors } = useTheme();
  const query = useQuery(KEY, loadInbox);
  const { state } = query;
  if (state.status === 'loading') {
    return (
      <View testID="inbox-loading" style={{ flex: 1, backgroundColor: colors.bg }}>
        <StateView kind="loading" />
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <Failure
        reason={state.reason}
        traceId={state.traceId}
        offline={state.offline}
        onRetry={query.refresh}
      />
    );
  }
  return <Ready data={state.data} state={state} query={query} props={props} />;
}
