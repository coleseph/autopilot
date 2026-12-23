import { Badge, Button, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadProfile, searchTitles } from '../../../../lib/profiles-api.js';
import {
  NOTICE_TEXT,
  decodeIssues,
  failureText,
  isId,
  profileCard,
} from '../../../../lib/profiles-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { addTitleAction, removeTitleAction, updateProfileAction } from '../actions.js';

export const metadata: Metadata = { title: 'Profile' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly params: Promise<{ profileId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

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

const describe = (id: string, hint: boolean, error: string | undefined) => {
  const ids = [hint ? `${id}-hint` : '', error === undefined ? '' : `${id}-err`].filter(Boolean);
  return ids.length === 0 ? undefined : ids.join(' ');
};

export default async function ProfilePage({ params, searchParams }: Props) {
  const { profileId } = await params;
  if (!isId(profileId)) notFound();
  const q = await searchParams;
  const deps = await serverDeps();
  const res = await loadProfile(deps, profileId);
  if (!res.ok && res.reason === 'not_found') notFound();
  if (!res.ok) {
    return (
      <>
        <h1>Profile</h1>
        <ErrorState title="Could not load this profile" description={failureText(res.reason)} />
        <p>
          <Link href="/profiles">Back to profiles</Link>
        </p>
      </>
    );
  }
  const p = res.value;
  const card = profileCard(p);
  const errors = decodeIssues(one(q.fe));
  const error = one(q.error);
  const notice = one(q.notice);
  const search = (one(q.q) ?? '').trim().slice(0, 100);
  const found = search === '' ? null : await searchTitles(deps, search);
  const chosen = new Set(p.titles.map((t) => t.titleId));
  const archived = card.archived;
  return (
    <>
      <h1>
        {p.name} {p.isDefault ? <Badge tone="neutral">Default</Badge> : null}{' '}
        {archived ? <Badge tone="attention">Archived</Badge> : null}
      </h1>
      <p>
        <Link href="/profiles">Back to profiles</Link>
      </p>
      {error !== undefined ? <p role="alert">{failureText(error)}</p> : null}
      {error === undefined && notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice) ? (
        <p role="status">{NOTICE_TEXT[notice]}</p>
      ) : null}

      <section aria-labelledby="settings-heading">
        <h2 id="settings-heading">Settings</h2>
        <form action={updateProfileAction} noValidate>
          <input type="hidden" name="profileId" value={p.id} />
          <Field id="s-name" label="Name" error={errors.name}>
            <input
              id="s-name"
              name="name"
              defaultValue={p.name}
              required
              maxLength={80}
              autoComplete="off"
              disabled={archived}
              aria-invalid={errors.name === undefined ? undefined : true}
              aria-describedby={describe('s-name', false, errors.name)}
            />
          </Field>
          <Field id="s-autonomy" label="How applications are sent" error={errors.autonomy}>
            <select
              id="s-autonomy"
              name="autonomy"
              defaultValue={p.autonomy === 'manual' || p.autonomy === 'one_tap' ? p.autonomy : ''}
              disabled={archived}
            >
              <option value="">Use my account setting</option>
              <option value="manual">Manual</option>
              <option value="one_tap">One-tap</option>
            </select>
          </Field>
          <Field
            id="s-daily"
            label="Daily limit"
            hint="1 to 25. Leave blank to use your account limit."
            error={errors.dailyCap}
          >
            <input
              id="s-daily"
              name="dailyCap"
              type="number"
              min={1}
              max={25}
              inputMode="numeric"
              defaultValue={p.dailyCap ?? ''}
              disabled={archived}
              aria-invalid={errors.dailyCap === undefined ? undefined : true}
              aria-describedby={describe('s-daily', true, errors.dailyCap)}
            />
          </Field>
          <Field
            id="s-weekly"
            label="Weekly limit"
            hint="1 to 100. Leave blank to use your account limit."
            error={errors.weeklyCap}
          >
            <input
              id="s-weekly"
              name="weeklyCap"
              type="number"
              min={1}
              max={100}
              inputMode="numeric"
              defaultValue={p.weeklyCap ?? ''}
              disabled={archived}
              aria-invalid={errors.weeklyCap === undefined ? undefined : true}
              aria-describedby={describe('s-weekly', true, errors.weeklyCap)}
            />
          </Field>
          <Field
            id="s-fit"
            label="Minimum fit"
            hint="50 to 100. Jobs scoring below this are not prepared. Leave blank for the default."
            error={errors.fitThreshold}
          >
            <input
              id="s-fit"
              name="fitThreshold"
              type="number"
              min={50}
              max={100}
              inputMode="numeric"
              defaultValue={p.fitThreshold ?? ''}
              disabled={archived}
              aria-invalid={errors.fitThreshold === undefined ? undefined : true}
              aria-describedby={describe('s-fit', true, errors.fitThreshold)}
            />
          </Field>
          <Field
            id="s-email"
            label="Contact email for this profile"
            hint="Optional. Must be a plus address of your account email."
            error={errors.contactEmailOverride}
          >
            <input
              id="s-email"
              name="contactEmailOverride"
              type="email"
              defaultValue={p.contactEmailOverride ?? ''}
              autoComplete="off"
              disabled={archived}
              aria-invalid={errors.contactEmailOverride === undefined ? undefined : true}
              aria-describedby={describe('s-email', true, errors.contactEmailOverride)}
            />
          </Field>
          {archived ? (
            <p>This profile is archived and cannot be changed.</p>
          ) : (
            <Button type="submit">Save settings</Button>
          )}
        </form>
      </section>

      <nav aria-label="More about this profile">
        <ul>
          <li>
            <Link href={`/profiles/${p.id}/preferences`}>Job preferences</Link>
          </li>
          <li>
            <Link href={`/profiles/${p.id}/answers`}>Answers for this profile</Link>
          </li>
        </ul>
      </nav>

      <section aria-labelledby="titles-heading">
        <h2 id="titles-heading">Target titles</h2>
        {errors.titles !== undefined ? <p role="alert">{errors.titles}</p> : null}
        {p.titles.length === 0 ? (
          <p>No target titles yet. Search below to add up to 10.</p>
        ) : (
          <ul aria-label="Current target titles">
            {p.titles.map((t) => (
              <li key={t.titleId}>
                {t.title === '' ? 'Unnamed title' : t.title}
                {archived ? null : (
                  <form action={removeTitleAction}>
                    <input type="hidden" name="profileId" value={p.id} />
                    <input type="hidden" name="titleId" value={t.titleId} />
                    <Button type="submit" variant="secondary" aria-label={`Remove ${t.title}`}>
                      Remove
                    </Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {archived ? null : (
          <>
            <form method="get" role="search" aria-label="Search job titles">
              <label htmlFor="t-q">Search job titles</label>{' '}
              <input id="t-q" name="q" type="search" defaultValue={search} maxLength={100} />{' '}
              <Button type="submit" variant="secondary">
                Search
              </Button>
            </form>
            {found === null ? null : !found.ok ? (
              <p role="alert">{failureText(found.reason)}</p>
            ) : found.value.hits.length === 0 ? (
              <p role="status">No titles matched that search.</p>
            ) : (
              <>
                <ul aria-label="Search results">
                  {found.value.hits.map((h) => (
                    <li key={h.id}>
                      {h.title} <span>({h.familyName})</span>
                      {chosen.has(h.id) ? (
                        <Badge tone="neutral">Added</Badge>
                      ) : (
                        <form action={addTitleAction}>
                          <input type="hidden" name="profileId" value={p.id} />
                          <input type="hidden" name="titleId" value={h.id} />
                          <Button type="submit" variant="secondary" aria-label={`Add ${h.title}`}>
                            Add
                          </Button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
                {found.value.attributions.map((a) => (
                  <p key={a.tag}>
                    {a.text} <a href={a.url}>{a.licence}</a>
                  </p>
                ))}
              </>
            )}
          </>
        )}
      </section>
    </>
  );
}
