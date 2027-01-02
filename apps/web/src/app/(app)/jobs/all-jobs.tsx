/** T-962: the All jobs tab. Search box and filters in the address; one result per role. */
import {
  loosenCountText,
  loosenHint,
  parseSearch,
  roleAgeText,
  rolePayText,
  roleWhere,
  searchFiltersActive,
  searchHref,
  SEARCH_PAY_CHOICES,
  SEARCH_POSTED_CHOICES,
  SEARCH_REMOTE_LABEL,
  SEARCH_SORT_LABEL,
  FAILURE_TEXT,
} from '@autopilot/app-client/jobs';
import { JOB_SEARCH_SORTS, REMOTE_TYPES, type RoleSummary } from '@autopilot/contracts';
import { EmptyState, ErrorState, Field, FilterBar, Input, Pagination, Select } from '@autopilot/ui';
import { loadApplyProfileId, loadLoosenOptions, loadSavedRoleIds, searchJobs } from '../../../lib/job-search-api.js';
import { MarkButtons } from './role-marks.js';
import type { serverDeps } from '../../../lib/server-api.js';

type Raw = Record<string, string | string[] | undefined>;
const BASE = '/jobs?view=all';

function RoleCard({
  role,
  saved,
  profileId,
}: {
  role: RoleSummary;
  saved: boolean;
  profileId: string | null;
}) {
  const company = role.company === null ? null : role.company.name;
  return (
    <li>
      <h3>
        <a href={`/jobs/role/${role.roleId}`}>{role.title}</a>
        {company === null ? '' : ` at ${company}`}
      </h3>
      <p>{roleWhere(role)}</p>
      <p>
        {rolePayText(role.pay)} · {roleAgeText(role.firstListedAt, new Date())}
      </p>
      <MarkButtons roleId={role.roleId} saved={saved} profileId={profileId} />
    </li>
  );
}

function Filters({ q }: { q: ReturnType<typeof parseSearch> }) {
  return (
    <FilterBar label="Search and filter all jobs">
      <input type="hidden" name="view" value="all" />
      <Field label="Search">
        <Input name="q" type="search" defaultValue={q.q ?? ''} maxLength={200} />
      </Field>
      <Field label="Work style">
        <Select name="remote" defaultValue={q.remote?.[0] ?? ''}>
          <option value="">Any</option>
          {REMOTE_TYPES.map((r) => (
            <option key={r} value={r}>
              {SEARCH_REMOTE_LABEL[r]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Lowest yearly pay">
        <Select name="minPay" defaultValue={q.minPay === undefined ? '' : String(q.minPay)}>
          <option value="">Any pay</option>
          {SEARCH_PAY_CHOICES.map((p) => (
            <option key={p} value={p}>
              {p.toLocaleString('en-US')} or more
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Posted within">
        <Select
          name="postedWithin"
          defaultValue={q.postedWithin === undefined ? '' : String(q.postedWithin)}
        >
          <option value="">Any time</option>
          {SEARCH_POSTED_CHOICES.map((d) => (
            <option key={d} value={d}>
              {d === 1 ? '1 day' : `${String(d)} days`}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Visa sponsorship">
        <Select name="sponsorship" defaultValue={q.sponsorship ?? ''}>
          <option value="">Any</option>
          <option value="stated_yes">The posting says it sponsors</option>
          <option value="not_ruled_out">Not ruled out</option>
        </Select>
      </Field>
      <Field label="Sort by">
        <Select name="sort" defaultValue={q.sort ?? 'relevant'}>
          {JOB_SEARCH_SORTS.filter((s) => s !== 'for_me').map((s) => (
            <option key={s} value={s}>
              {SEARCH_SORT_LABEL[s]}
            </option>
          ))}
        </Select>
      </Field>
    </FilterBar>
  );
}

/** Saving a search uses the saved searches page (T-963), with this search's words and work styles. */
function SaveSearchLinks({ q }: { q: ReturnType<typeof parseSearch> }) {
  const carried = searchHref('/jobs/saved', { q: q.q, remote: q.remote });
  return (
    <p>
      {q.q === undefined && q.remote === undefined ? null : (
        <>
          <a href={carried}>Save this search</a>
          {' · '}
        </>
      )}
      <a href="/jobs/saved">Your saved searches</a>
    </p>
  );
}

/** Nothing matched: the filters to loosen, each with the real number of jobs it would show. */
async function NothingMatches({
  q,
  deps,
}: {
  q: ReturnType<typeof parseSearch>;
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  const options = await loadLoosenOptions(deps, q);
  return (
    <EmptyState
      title="No jobs match"
      description={loosenHint(q)}
      action={
        options.length === 0 ? undefined : (
          <ul>
            {options.map((o) => (
              <li key={o.key}>
                <a href={searchHref(BASE, o.query)}>
                  {`Loosen “${o.label}”${o.count === null ? '' : ` to see ${loosenCountText(o)}`}`}
                </a>
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}

/** Works before onboarding: it needs no profile. */
export async function AllJobs({
  raw,
  deps,
}: {
  raw: Raw;
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  const q = parseSearch(raw);
  const [found, saved, profileId] = await Promise.all([
    searchJobs(deps, q),
    loadSavedRoleIds(deps),
    loadApplyProfileId(deps),
  ]);
  return (
    <section aria-labelledby="all-heading">
      <h2 id="all-heading">All jobs</h2>
      <Filters q={q} />
      <SaveSearchLinks q={q} />
      {searchFiltersActive(q) ? (
        <p>
          <a href={searchHref(BASE, { q: q.q })}>Clear the filters</a>
        </p>
      ) : null}
      {!found.ok ? (
        <ErrorState
          title="Search is not working right now"
          description={FAILURE_TEXT[found.reason]}
        />
      ) : found.value.results.length === 0 ? (
        <NothingMatches q={q} deps={deps} />
      ) : (
        <>
          <ul>
            {found.value.results.map((r) => (
              <RoleCard
                key={r.roleId}
                role={r}
                saved={saved.has(r.roleId)}
                profileId={profileId}
              />
            ))}
          </ul>
          {found.value.next === null ? null : (
            <Pagination nextHref={searchHref(BASE, q, { cursor: found.value.next })} />
          )}
        </>
      )}
    </section>
  );
}
