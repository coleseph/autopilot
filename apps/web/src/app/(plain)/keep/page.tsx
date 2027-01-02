import type { GuestOffer } from '@autopilot/contracts';
import { Button, Card, Cluster, EmptyState, ErrorState, PageHeader, Stack } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadOffer } from '../../../lib/guest-offer-api.js';
import {
  eligibilityRows,
  factRows,
  KEEP_ERROR,
  type EligibilityRow,
} from '../../../lib/keep-view.js';
import { searchTitles } from '../../../lib/profiles-api.js';
import { serverDeps } from '../../../lib/server-api.js';
import { discardAction, keepAction, pickTitleAction } from './actions.js';

export const metadata: Metadata = { title: 'Keep what you told us' };
export const dynamic = 'force-dynamic';

const one = (v: string | string[] | undefined): string => (typeof v === 'string' ? v.trim() : '');

/** Employers may be sent these, so each has its own yes and none is chosen beforehand. */
function Eligibility({ row }: { readonly row: EligibilityRow }) {
  const list = row.options.length > 1;
  return (
    <fieldset>
      <legend>{row.said}</legend>
      {row.saved ? (
        <p>You have an answer to this in your account already. It stays as it is.</p>
      ) : list ? (
        <label htmlFor={row.name}>
          Which one? Leave it empty to save nothing.{' '}
          <select id={row.name} name={row.name} defaultValue="">
            <option value="">Do not save</option>
            {row.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        row.options.map((o) => (
          <label key={o.value}>
            <input type="checkbox" name={row.name} value={o.value} /> {o.label}
          </label>
        ))
      )}
    </fieldset>
  );
}

function Facts({ offer }: { readonly offer: GuestOffer }) {
  return (
    <Card>
      <h2>What you told us</h2>
      <dl>
        {factRows(offer).map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.text}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/** Nothing can be matched without a title, so it is asked for before anything can be saved. */
async function PickTitle({ query }: { readonly query: string }) {
  const found = query === '' ? null : await searchTitles(await serverDeps(), query);
  return (
    <Card>
      <h2>Which job are you looking for?</h2>
      <p>Pick a job title first. Then you can save the rest.</p>
      <form action="/keep" method="get" role="search">
        <label htmlFor="title">Job title</label>{' '}
        <input id="title" name="title" defaultValue={query} required maxLength={100} />{' '}
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {found === null ? null : !found.ok ? (
        <p role="alert">{KEEP_ERROR.unavailable}</p>
      ) : found.value.hits.length === 0 ? (
        <p role="status">No job title matches that. Try another word.</p>
      ) : (
        <>
          <ul>
            {found.value.hits.map((t) => (
              <li key={t.id}>
                <form action={pickTitleAction}>
                  <input type="hidden" name="titleId" value={t.id} />
                  <Button type="submit" variant="secondary">
                    {t.title}
                  </Button>
                </form>
              </li>
            ))}
          </ul>
          {found.value.attributions.map((x) => (
            <p key={x.tag}>
              {x.text} <a href={x.url}>{x.licence}</a>
            </p>
          ))}
        </>
      )}
    </Card>
  );
}

/** The two buttons stand side by side, so "save" sits outside its form. */
const KEEP = 'keep';

function Save({ offer }: { readonly offer: GuestOffer }) {
  const rows = eligibilityRows(offer);
  return (
    <form id={KEEP} action={keepAction}>
      <input type="hidden" name="seen" value={offer.seen} />
      <input type="hidden" name="more" value={offer.hasProfile ? 'yes' : 'no'} />
      {rows.length === 0 ? null : (
        <Card>
          <h2>Answers that go to employers</h2>
          <p>
            Application forms ask these. We fill in only what you save here, and anything you leave
            out is deleted.
          </p>
          {rows.map((r) => (
            <Eligibility key={r.name} row={r} />
          ))}
        </Card>
      )}
      {offer.hasProfile ? (
        <p>This makes a new profile. The profiles you have stay as they are.</p>
      ) : null}
    </form>
  );
}

function Offer({ offer, query }: { readonly offer: GuestOffer; readonly query: string }) {
  const canSave = offer.titles.length > 0 && !offer.atProfileLimit;
  return (
    <Stack gap="4">
      <PageHeader
        title="Keep what you told us?"
        description="Somebody told us this in this browser before you signed in. If it was not you, discard it."
      />
      <p>
        It would go to the account <strong>{offer.account}</strong>. Nothing is saved until you say
        so.
      </p>
      <Facts offer={offer} />
      {offer.titles.length === 0 ? <PickTitle query={query} /> : null}
      {offer.atProfileLimit ? (
        <p>
          {KEEP_ERROR.limit} <Link href="/profiles">Your profiles</Link>
        </p>
      ) : null}
      {canSave ? <Save offer={offer} /> : null}
      <Cluster>
        {canSave ? (
          <Button type="submit" form={KEEP} variant="secondary">
            {offer.hasProfile ? 'Make a new profile' : 'Save these'}
          </Button>
        ) : null}
        <form action={discardAction}>
          <input type="hidden" name="more" value={offer.hasProfile ? 'yes' : 'no'} />
          <Button type="submit" variant="secondary">
            Discard
          </Button>
        </form>
      </Cluster>
      <p>If you leave this page, it stays here for a day and then is deleted.</p>
    </Stack>
  );
}

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function KeepPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadOffer(await serverDeps());
  const error = one(q.error);
  if (!res.ok)
    return (
      <>
        <PageHeader title="Keep what you told us?" />
        <ErrorState
          title="Could not load what you told us"
          description="Try again in a moment. It stays here for a day."
        />
      </>
    );
  if (res.value === null)
    return (
      <>
        <PageHeader title="Keep what you told us?" />
        <EmptyState
          title="There is nothing here to save"
          description="What you say before signing in is kept for a day and then deleted."
        />
        <p>
          <Link href="/onboarding">Go on setting up</Link>
        </p>
      </>
    );
  return (
    <>
      {Object.hasOwn(KEEP_ERROR, error) ? (
        <p role="alert">{KEEP_ERROR[error as keyof typeof KEEP_ERROR]}</p>
      ) : null}
      <Offer offer={res.value} query={one(q.title)} />
    </>
  );
}
