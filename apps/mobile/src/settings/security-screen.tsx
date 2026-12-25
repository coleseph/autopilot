/** Settings > Security on the phone (T-931): web sessions, paired devices, and remove with step-up. */
import { useEffect, useState } from 'react';
import {
  SECURITY_FAILURE_TEXT,
  SECURITY_NOTICES,
  deviceKindLabel,
  hasOtherSessions,
  methodLabel,
  orderDevices,
  orderSessions,
  loadSecurity,
  revokeDevice,
  revokeOtherSessions,
  revokeSession,
  type SecurityNotice,
  type SecurityPageData,
} from '@autopilot/app-client/security';
import type { Call, Outcome } from '@autopilot/app-client';
import type { DeviceSummary, SessionSummary } from '@autopilot/contracts';
import { keyOf, referenceOf, useData, useQuery, useWrite } from '../data';
import { useStepUp } from '../session/step-up/prompt';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Page,
  PageHeader,
  Section,
  Stack,
  Switch,
  Text,
} from '../ui';
import { callWithGrant } from './grant-call';
import { useThisPhone, type ThisPhone } from './environment';
import { WriteNotice } from './write-notice';
import { SECURITY_COPY } from './copy';

const when = (iso: string) => new Date(iso).toLocaleString();
type Remove = (id: string) => void;

function SessionRow({ s, onRemove }: { s: SessionSummary; onRemove: Remove }) {
  return (
    <Card>
      <Text bold>{s.device}</Text>
      {s.current ? <Badge tone="info">This session</Badge> : null}
      <Text color="textMuted">
        {methodLabel(s.authMethod)} · network {s.ipPrefix} · started {when(s.createdAt)} · last
        active {when(s.lastActiveAt)}
      </Text>
      {s.current ? null : (
        <Button
          variant="secondary"
          onPress={() => {
            onRemove(s.id);
          }}
        >
          Sign out this session
        </Button>
      )}
    </Card>
  );
}

function DeviceRow({ d, mine, onRemove }: { d: DeviceSummary; mine: boolean; onRemove: Remove }) {
  return (
    <Card>
      <Text bold>{d.deviceLabel}</Text>
      <Badge tone={mine ? 'info' : 'neutral'}>{mine ? 'This phone' : deviceKindLabel(d)}</Badge>
      <Text color="textMuted">
        {deviceKindLabel(d)} · Paired {when(d.pairedAt)} · last used {when(d.lastRefreshAt)}
      </Text>
      <Button
        variant="danger"
        onPress={() => {
          onRemove(d.pairingId);
        }}
      >
        {mine ? 'Sign out this phone' : 'Remove this device'}
      </Button>
    </Card>
  );
}

/** The app lock switch: a setting of this phone only, read from and saved to the secure store. */
function AppLockRow({ lock }: { lock: ThisPhone['appLock'] }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    void lock.enabled().then(setOn);
  }, [lock]);
  return (
    <Section title="On this phone">
      <Switch
        label={SECURITY_COPY.appLockLabel}
        hint={SECURITY_COPY.appLockHint}
        checked={on}
        onChange={(next) => {
          setOn(next);
          void lock.set(next);
        }}
      />
    </Section>
  );
}

function Lists({
  data,
  mineId,
  actions,
}: {
  data: SecurityPageData;
  mineId: string | null;
  actions: { session: Remove; device: Remove; others: () => void };
}) {
  const sessions = orderSessions(data.sessions);
  const devices = orderDevices(data.devices);
  return (
    <>
      <Section title="Where you are signed in on the web">
        {sessions.length === 0 ? (
          <EmptyState title="No sessions" description="Nothing is signed in on the web." />
        ) : (
          sessions.map((s) => <SessionRow key={s.id} s={s} onRemove={actions.session} />)
        )}
        {hasOtherSessions(sessions) ? (
          <Button variant="danger" onPress={actions.others}>
            Sign out all other web sessions
          </Button>
        ) : null}
      </Section>
      <Section title="Paired phones and browser extensions">
        {devices.length === 0 ? (
          <EmptyState
            title="No paired devices"
            description="Phones and extensions you pair show up here."
          />
        ) : (
          devices.map((d) => (
            <DeviceRow
              key={d.pairingId}
              d={d}
              mine={d.pairingId === mineId}
              onRemove={actions.device}
            />
          ))
        )}
      </Section>
    </>
  );
}

type Args = { kind: 'session'; id: string } | { kind: 'device'; id: string } | { kind: 'others' };

function sendFor(args: Args, c: Call): Promise<Outcome<unknown>> {
  if (args.kind === 'session') return revokeSession(c, args.id);
  return args.kind === 'device' ? revokeDevice(c, args.id) : revokeOtherSessions(c);
}

/** This phone: revoke its own pairing and wipe it here at once (T-910 section 5), after a yes. */
function confirmSignOut(phone: ThisPhone): void {
  void ConfirmDialog({
    title: SECURITY_COPY.signOutPhoneTitle,
    message: SECURITY_COPY.signOutPhoneBody,
    confirmLabel: SECURITY_COPY.signOutPhoneConfirm,
    destructive: true,
  }).then((yes) => (yes ? phone.signOut() : undefined));
}

export function SecurityScreen() {
  const { transport } = useData();
  const phone = useThisPhone();
  const stepUp = useStepUp();
  const query = useQuery<SecurityPageData>(keyOf('security.page'), loadSecurity);
  const [notice, setNotice] = useState<SecurityNotice | null>(null);
  const write = useWrite<Args, unknown>((call, args) => {
    // Signing out the other web sessions, or removing a different device, asks for a step-up first.
    return stepUp.perform(
      {
        label: args.kind === 'others' ? SECURITY_COPY.othersLabel : SECURITY_COPY.deviceLabel,
        run: (grant) => sendFor(args, grant === undefined ? call : callWithGrant(transport, grant)),
      },
      'security',
    );
  });
  const finish = async (args: Args, notice: SecurityNotice) => {
    const out = await write.run(args);
    if (out?.ok === true) {
      setNotice(notice);
      query.refresh();
    }
  };
  const removeDevice: Remove = (id) => {
    if (id !== phone.pairingId()) return void finish({ kind: 'device', id }, 'device_revoked');
    confirmSignOut(phone);
  };
  return (
    <Page>
      <PageHeader title="Security" description={SECURITY_COPY.intro} />
      {notice === null ? null : <Text accessibilityRole="alert">{SECURITY_NOTICES[notice]}</Text>}
      <WriteNotice state={write.state} text={SECURITY_FAILURE_TEXT} />
      <AppLockRow lock={phone.appLock} />
      <State query={query}>
        {(data) => (
          <Lists
            data={data}
            mineId={phone.pairingId()}
            actions={{
              session: (id) => void finish({ kind: 'session', id }, 'session_revoked'),
              device: removeDevice,
              others: () => void finish({ kind: 'others' }, 'others_revoked'),
            }}
          />
        )}
      </State>
    </Page>
  );
}

function State({
  query,
  children,
}: {
  query: ReturnType<typeof useQuery<SecurityPageData>>;
  children: (data: SecurityPageData) => React.ReactNode;
}) {
  const s = query.state;
  if (s.status === 'loading') return <LoadingState />;
  if (s.status === 'error')
    return (
      <ErrorState
        title="Could not load your security settings"
        description={SECURITY_FAILURE_TEXT[s.reason]}
        reference={referenceOf(s.traceId)}
        onRetry={query.refresh}
      />
    );
  return <Stack>{children(s.data)}</Stack>;
}
