/**
 * Settings > Notifications on the phone (T-935 part 3, docs/design/T-935.md D2 and D8): push on
 * this device, and the same preferences the web screen edits, through the same app-client calls.
 * A change on either side shows on the other after a refetch (AC 4), and a refused permission
 * shows how to turn it on and never asks again by itself (AC 3).
 */
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  FIELD,
  KIND_TEXT,
  channelField,
  hourLabel,
  loadNotificationSettings,
  prefsBodyFromForm,
  savePrefs,
  timezoneOptions,
  type NotificationSettings,
} from '@autopilot/app-client/notifications';
import type { FailureReason } from '@autopilot/app-client';
import type { SetNotificationPrefsInput } from '@autopilot/contracts';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { PUSH_SETTINGS_COPY, pushSection } from '../notifications/push-copy';
import { usePushStatus } from '../notifications/push-status';
import {
  Button,
  Card,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Page,
  PageHeader,
  Select,
  Stack,
  Switch,
  Text,
} from '../ui';
import { NOTIFICATIONS_COPY } from './copy';
import { OldDataBanner } from '../shell/notes';
import { WriteNotice } from './write-notice';

export const NOTIFICATIONS_SCREEN = '/more/settings/notifications';

type Prefs = NotificationSettings['prefs'];
type Draft = Record<string, string | boolean>;

const FAILURE: Readonly<Record<FailureReason, string>> = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'Check the highlighted values, then save again.',
  not_found: 'Something went wrong on our side. Try again in a moment.',
  limit_reached: 'Too many changes at once. Wait a moment, then try again.',
  unavailable: 'Notifications are unavailable right now. Nothing was changed.',
  step_up_required: 'Something went wrong on our side. Try again in a moment.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
};

/** What the form holds, from what the server says. Account kinds are locked on and never edited. */
export function draftOf(p: Prefs): Draft {
  const d: Draft = {
    [FIELD.digestHour]: String(p.digestHour),
    [FIELD.quietEnabled]: p.quiet.enabled,
    [FIELD.quietStart]: p.quiet.start,
    [FIELD.quietEnd]: p.quiet.end,
    [FIELD.timezone]: p.timezone,
  };
  for (const k of p.kinds) {
    if (k.locked) continue;
    d[channelField('push', k.kind)] = k.push;
    d[channelField('email', k.kind)] = k.email;
  }
  return d;
}

const formOf = (d: Draft) => ({
  get: (name: string) => {
    const v = d[name];
    return typeof v === 'string' ? v : undefined;
  },
  has: (name: string) => d[name] === true || typeof d[name] === 'string',
});

function PushSection() {
  const { plan, connected, source } = usePushStatus();
  useEffect(() => {
    void source.refresh();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void source.refresh();
    });
    return () => {
      sub.remove();
    };
  }, [source]);
  const section = pushSection(plan, connected);
  return (
    <Card>
      <Text bold>{PUSH_SETTINGS_COPY.title}</Text>
      {section === 'blocked' ? (
        <>
          <Text accessibilityRole="alert">{PUSH_SETTINGS_COPY.blockedTitle}</Text>
          <Text>{PUSH_SETTINGS_COPY.blockedSteps}</Text>
          <Button
            onPress={() => {
              void source.openSettings();
            }}
          >
            {PUSH_SETTINGS_COPY.openSettings}
          </Button>
        </>
      ) : (
        <Text>{PUSH_SETTINGS_COPY[section]}</Text>
      )}
    </Card>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }));

type SetField = (name: string, value: string | boolean) => void;

function KindRows({
  kinds,
  draft,
  set,
}: {
  readonly kinds: Prefs['kinds'];
  readonly draft: Draft;
  readonly set: SetField;
}) {
  return (
    <>
      {kinds
        .filter((k) => !k.locked)
        .map((k) => (
          <Card key={k.kind}>
            <Text bold>{KIND_TEXT[k.kind].label}</Text>
            <Text color="textMuted">{KIND_TEXT[k.kind].hint}</Text>
            <Switch
              label={`${KIND_TEXT[k.kind].label}: push`}
              checked={draft[channelField('push', k.kind)] === true}
              onChange={(v) => {
                set(channelField('push', k.kind), v);
              }}
            />
            <Switch
              label={`${KIND_TEXT[k.kind].label}: email`}
              checked={draft[channelField('email', k.kind)] === true}
              onChange={(v) => {
                set(channelField('email', k.kind), v);
              }}
            />
          </Card>
        ))}
    </>
  );
}

function ScheduleFields({
  draft,
  errors,
  set,
}: {
  readonly draft: Draft;
  readonly errors: Readonly<Record<string, string>>;
  readonly set: SetField;
}) {
  const zones = timezoneOptions(String(draft[FIELD.timezone] ?? 'UTC')).map((z) => ({
    value: z,
    label: z,
  }));
  return (
    <>
      <Field label="Daily digest hour" error={errors[FIELD.digestHour]}>
        <Select
          options={HOURS}
          value={String(draft[FIELD.digestHour] ?? '')}
          onChange={(v) => {
            set(FIELD.digestHour, v);
          }}
        />
      </Field>
      <Switch
        label="Quiet hours"
        hint={NOTIFICATIONS_COPY.quietHint}
        checked={draft[FIELD.quietEnabled] === true}
        onChange={(v) => {
          set(FIELD.quietEnabled, v);
        }}
      />
      <Field label="Quiet from (like 22:00)" error={errors[FIELD.quietStart]}>
        <Input
          value={String(draft[FIELD.quietStart] ?? '')}
          onChangeText={(v) => {
            set(FIELD.quietStart, v);
          }}
        />
      </Field>
      <Field label="Quiet until (like 07:00)" error={errors[FIELD.quietEnd]}>
        <Input
          value={String(draft[FIELD.quietEnd] ?? '')}
          onChangeText={(v) => {
            set(FIELD.quietEnd, v);
          }}
        />
      </Field>
      <Field label="Time zone" error={errors[FIELD.timezone]}>
        <Select
          options={zones}
          value={String(draft[FIELD.timezone] ?? '')}
          onChange={(v) => {
            set(FIELD.timezone, v);
          }}
        />
      </Field>
    </>
  );
}

function Preferences({ prefs, onSaved }: { prefs: Prefs; onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(prefs));
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [saved, setSaved] = useState(false);
  // A newer copy from the server (a change made on the web) replaces what is on screen, but only
  // while nothing here has been edited: a late read never undoes a switch the person just changed.
  const edited = useRef(false);
  useEffect(() => {
    if (!edited.current) setDraft(draftOf(prefs));
  }, [prefs]);
  const write = useWrite<SetNotificationPrefsInput, Prefs>((call, body) => savePrefs(call, body));
  const set = (name: string, value: string | boolean) => {
    setSaved(false);
    edited.current = true;
    setDraft((d) => ({ ...d, [name]: value }));
  };
  return (
    <Stack>
      <WriteNotice state={write.state} text={FAILURE} />
      <KindRows kinds={prefs.kinds} draft={draft} set={set} />
      <ScheduleFields draft={draft} errors={errors} set={set} />
      {saved ? <Text accessibilityRole="alert">{NOTIFICATIONS_COPY.saved}</Text> : null}
      <Button
        onPress={() => {
          const parsed = prefsBodyFromForm(formOf(draft));
          if (!parsed.ok) {
            setErrors(parsed.fieldErrors);
            return;
          }
          setErrors({});
          void write.run(parsed.body).then((res) => {
            if (res?.ok === true) {
              edited.current = false;
              setSaved(true);
              onSaved();
            }
            return res;
          });
        }}
      >
        {NOTIFICATIONS_COPY.save}
      </Button>
    </Stack>
  );
}

export function NotificationsScreen() {
  const query = useQuery<NotificationSettings>(
    keyOf('notifications.settings'),
    loadNotificationSettings,
  );
  const s = query.state;
  return (
    <Page>
      <PageHeader title={NOTIFICATIONS_COPY.title} description={NOTIFICATIONS_COPY.intro} />
      <PushSection />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title="Could not load your notification choices"
          description={FAILURE[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' && s.old ? (
        <OldDataBanner fetchedAt={s.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      {s.status === 'ready' ? <Preferences prefs={s.data.prefs} onSaved={query.refresh} /> : null}
    </Page>
  );
}
