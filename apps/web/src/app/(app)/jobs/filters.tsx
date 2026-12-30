/** T-852: sorting and quick filters as a plain GET form, so the state lives in the address. */
import { Field, FilterBar, Input, Select } from '@autopilot/ui';
import {
  AGE_CHOICES,
  FEED_SORTS,
  PAY_CHOICES,
  SORT_LABEL,
  WORK_STYLE_LABEL,
  type FeedState,
} from '@autopilot/app-client/jobs';
import { WORK_STYLES } from '@autopilot/contracts';

function PayField({ pay }: { pay: number | null }) {
  return (
    <Field label="Lowest yearly pay">
      <Select name="pay" defaultValue={pay === null ? '' : String(pay)}>
        <option value="">Any pay</option>
        {PAY_CHOICES.map((p) => (
          <option key={p} value={p}>
            {p.toLocaleString('en-US')} or more
          </option>
        ))}
      </Select>
    </Field>
  );
}

function AgeField({ age }: { age: number | null }) {
  return (
    <Field label="Posted within">
      <Select name="age" defaultValue={age === null ? '' : String(age)}>
        <option value="">Any time</option>
        {AGE_CHOICES.map((d) => (
          <option key={d} value={d}>
            {d === 1 ? '1 day' : `${String(d)} days`}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function JobFilters({
  state,
  profileId,
  workTypes,
}: {
  state: FeedState;
  profileId: string;
  /** Offered only when some posting states one. */
  workTypes: readonly string[];
}) {
  return (
    <FilterBar label="Sort and filter jobs">
      <input type="hidden" name="profile" value={profileId} />
      <input type="hidden" name="lane" value={state.lane} />
      <Field label="Sort by">
        <Select name="sort" defaultValue={state.sort}>
          {FEED_SORTS.map((s) => (
            <option key={s} value={s}>
              {SORT_LABEL[s]}
            </option>
          ))}
        </Select>
      </Field>
      <PayField pay={state.pay} />
      <Field label="Place">
        <Input name="place" type="search" defaultValue={state.place} maxLength={80} />
      </Field>
      <Field label="Work style">
        <Select name="work" defaultValue={state.work ?? ''}>
          <option value="">Any</option>
          {WORK_STYLES.map((w) => (
            <option key={w} value={w}>
              {WORK_STYLE_LABEL[w]}
            </option>
          ))}
        </Select>
      </Field>
      <AgeField age={state.age} />
      {workTypes.length === 0 ? null : (
        <Field label="Work type">
          <Select name="type" defaultValue={state.type}>
            <option value="">Any</option>
            {workTypes.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </FilterBar>
  );
}
