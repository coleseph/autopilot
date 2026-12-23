import {
  ActionForm,
  DataTable,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  VisuallyHidden,
} from '@autopilot/ui';
import { NOTIFICATION_KINDS, type NotificationPrefsViewValue } from '@autopilot/contracts';
import type { Metadata } from 'next';
import { loadNotificationSettings } from '../../../../lib/notifications-api.js';
import {
  FIELD,
  KIND_TEXT,
  channelField,
  hourLabel,
  timezoneOptions,
} from '../../../../lib/notifications-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { savePrefsAction } from './actions.js';
import { PushSection } from './push-section.js';
import { TimezoneSelect } from './timezone-select.js';

export const metadata: Metadata = { title: 'Notifications' };
export const dynamic = 'force-dynamic';

type Row = NotificationPrefsViewValue['kinds'][number];

function Toggle({ row, channel }: { readonly row: Row; readonly channel: 'email' | 'push' }) {
  const text = `${KIND_TEXT[row.kind].label} by ${channel}`;
  return (
    <label className="ap-check">
      <input
        type="checkbox"
        {...(row.locked
          ? { disabled: true, checked: true, readOnly: true }
          : { name: channelField(channel, row.kind), defaultChecked: row[channel] })}
      />
      <VisuallyHidden>{row.locked ? `${text}, always on` : text}</VisuallyHidden>
    </label>
  );
}

export default async function NotificationSettingsPage() {
  const loaded = await loadNotificationSettings(await serverDeps());
  if (!loaded.ok) {
    return (
      <>
        <PageHeader title="Notifications" back={{ href: '/settings', label: 'Settings' }} />
        <ErrorState
          title="Could not load your notification settings"
          description="Reload the page in a moment."
        />
      </>
    );
  }
  const { prefs, vapidKey } = loaded.value;
  const rows = NOTIFICATION_KINDS.map((k) => prefs.kinds.find((p) => p.kind === k)).filter(
    (r): r is Row => r !== undefined,
  );
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Choose what reaches you, where, and when. Messages about your account always arrive by email."
        back={{ href: '/settings', label: 'Settings' }}
      />
      <ActionForm action={savePrefsAction} submitLabel="Save notification settings">
        <DataTable<Row>
          id="notification-kinds"
          caption="What to send, by channel"
          columns={[
            {
              key: 'kind',
              header: 'Message',
              cell: (r) => (
                <>
                  <strong>{KIND_TEXT[r.kind].label}</strong>
                  <br />
                  <span>{KIND_TEXT[r.kind].hint}</span>
                  {r.locked ? <span> Always on.</span> : null}
                </>
              ),
            },
            {
              key: 'email',
              header: 'Email',
              align: 'end',
              cell: (r) => <Toggle row={r} channel="email" />,
            },
            {
              key: 'push',
              header: 'Push',
              align: 'end',
              cell: (r) => <Toggle row={r} channel="push" />,
            },
          ]}
          rows={rows}
          rowKey={(r) => r.kind}
          empty={null}
        />
        <fieldset>
          <legend>Quiet hours</legend>
          <p>Nothing urgent waits. Everything else is held until quiet hours end.</p>
          <label className="ap-check ap-check--switch">
            <input
              type="checkbox"
              role="switch"
              name={FIELD.quietEnabled}
              defaultChecked={prefs.quiet.enabled}
            />
            <span>Hold messages during quiet hours</span>
          </label>
          <Field name={FIELD.quietStart} label="Quiet hours start">
            <Input type="time" defaultValue={prefs.quiet.start} />
          </Field>
          <Field name={FIELD.quietEnd} label="Quiet hours end">
            <Input type="time" defaultValue={prefs.quiet.end} />
          </Field>
        </fieldset>
        <Field name={FIELD.digestHour} label="Daily digest hour" hint="In your time zone.">
          <Select defaultValue={String(prefs.digestHour)}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={String(h)}>
                {hourLabel(h)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          name={FIELD.timezone}
          label="Time zone"
          hint="Quiet hours and the digest follow this zone."
        >
          <TimezoneSelect
            options={timezoneOptions(prefs.timezone)}
            value={prefs.timezone}
            saved={prefs.timezoneSet}
          />
        </Field>
      </ActionForm>
      <PushSection vapidKey={vapidKey} />
    </>
  );
}
