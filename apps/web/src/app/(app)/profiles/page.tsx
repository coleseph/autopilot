import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadProfiles } from '../../../lib/profiles-api.js';
import {
  NOTICE_TEXT,
  decodeIssues,
  failureText,
  profileCard,
  sortProfiles,
  type ProfileCard,
} from '../../../lib/profiles-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import {
  archiveProfileAction,
  createProfileAction,
  duplicateProfileAction,
  makeDefaultAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Profiles' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) return <p role="alert">{failureText(error)}</p>;
  if (notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice))
    return <p role="status">{NOTICE_TEXT[notice]}</p>;
  return null;
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <p>
      <label htmlFor={id}>{label}</label> {children}
      {hint === undefined ? null : <span id={`${id}-hint`}> {hint}</span>}
      {error === undefined ? null : (
        <span id={`${id}-err`} role="alert">
          {' '}
          {error}
        </span>
      )}
    </p>
  );
}

function RowButton({
  card,
  action,
  label,
}: {
  card: ProfileCard;
  action: (f: FormData) => Promise<void>;
  label: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="profileId" value={card.id} />
      <Button type="submit" variant="secondary" aria-label={`${label}: ${card.name}`}>
        {label}
      </Button>
    </form>
  );
}

function Row({ card }: { card: ProfileCard }) {
  return (
    <li>
      <h3>
        <Link href={`/profiles/${card.id}`}>{card.name}</Link>{' '}
        {card.isDefault ? <Badge tone="neutral">Default</Badge> : null}{' '}
        {card.archived ? <Badge tone="attention">Archived</Badge> : null}
      </h3>
      <p>{card.autonomy}</p>
      <p>
        {card.caps} {card.titles} {card.resumes}
      </p>
      {card.archived ? null : (
        <div>
          <RowButton card={card} action={duplicateProfileAction} label="Duplicate" />
          {card.isDefault ? null : (
            <RowButton card={card} action={makeDefaultAction} label="Make default" />
          )}
          {card.isDefault ? null : (
            <RowButton card={card} action={archiveProfileAction} label="Archive" />
          )}
        </div>
      )}
    </li>
  );
}

export default async function ProfilesPage({ searchParams }: Props) {
  const q = await searchParams;
  const showArchived = one(q.archived) === '1';
  const res = await loadProfiles(await serverDeps(), showArchived);
  const errors = decodeIssues(one(q.fe));
  const draftName = (one(q.name) ?? '').slice(0, 80);
  return (
    <>
      <h1>Profiles</h1>
      <p>
        A profile is one kind of search, with its own target titles, resume and limits. Autopilot
        never changes who you are on an application: your name and contact details come from your
        account.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      <section aria-labelledby="new-heading">
        <h2 id="new-heading">Create a profile</h2>
        <form action={createProfileAction} noValidate>
          <Field id="p-name" label="Name" error={errors.name}>
            <input
              id="p-name"
              name="name"
              defaultValue={draftName}
              required
              maxLength={80}
              autoComplete="off"
              aria-invalid={errors.name === undefined ? undefined : true}
              aria-describedby={errors.name === undefined ? undefined : 'p-name-err'}
            />
          </Field>
          <Field id="p-autonomy" label="How applications are sent" error={errors.autonomy}>
            <select id="p-autonomy" name="autonomy" defaultValue="">
              <option value="">Use my account setting</option>
              <option value="manual">Manual</option>
              <option value="one_tap">One-tap</option>
            </select>
          </Field>
          <Field
            id="p-daily"
            label="Daily limit"
            hint="1 to 25. Leave blank to use your account limit."
            error={errors.dailyCap}
          >
            <input
              id="p-daily"
              name="dailyCap"
              type="number"
              min={1}
              max={25}
              inputMode="numeric"
              aria-invalid={errors.dailyCap === undefined ? undefined : true}
              aria-describedby={`p-daily-hint${errors.dailyCap === undefined ? '' : ' p-daily-err'}`}
            />
          </Field>
          <Field
            id="p-weekly"
            label="Weekly limit"
            hint="1 to 100. Leave blank to use your account limit."
            error={errors.weeklyCap}
          >
            <input
              id="p-weekly"
              name="weeklyCap"
              type="number"
              min={1}
              max={100}
              inputMode="numeric"
              aria-invalid={errors.weeklyCap === undefined ? undefined : true}
              aria-describedby={`p-weekly-hint${errors.weeklyCap === undefined ? '' : ' p-weekly-err'}`}
            />
          </Field>
          <Button type="submit">Create profile</Button>
        </form>
      </section>
      <section aria-labelledby="list-heading">
        <h2 id="list-heading">Your profiles</h2>
        <p>
          <Link href={showArchived ? '/profiles' : '/profiles?archived=1'}>
            {showArchived ? 'Hide archived profiles' : 'Show archived profiles'}
          </Link>
        </p>
        {!res.ok ? (
          <ErrorState title="Could not load your profiles" description={failureText(res.reason)} />
        ) : res.value.length === 0 ? (
          <EmptyState
            title="No profiles yet"
            description="Create your first profile above. It collects the titles, resume and limits for one kind of search."
          />
        ) : (
          <ul>
            {sortProfiles(res.value).map((p) => (
              <Row key={p.id} card={profileCard(p)} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
