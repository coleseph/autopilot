/** Add or edit a role, a school, a project or a volunteer post (T-922, T-844). Dates use the shared input rules. */
import { useState } from 'react';
import type { ExperienceItem } from '@autopilot/contracts';
import { dateFromInput, monthValue, KIND_TEXT } from '@autopilot/app-client/experience';
import type { ItemBody } from '@autopilot/app-client/experience';
import { fieldErrors } from '@autopilot/app-client/profiles';
import { Button, Field, Input, RadioGroup, Sheet, Stack, Switch } from '../ui';

const DATE_HINT = 'Month and year as 2021-03, or just the year as 2021.';

type Kind = ExperienceItem['kind'];
const KINDS: readonly { value: Kind; label: string }[] = (
  ['role', 'education', 'project', 'volunteer'] as const
).map((value) => ({ value, label: KIND_TEXT[value] ?? value }));

function useItemForm(
  item: ExperienceItem | null,
  issues: Parameters<typeof fieldErrors>[0],
  onSave: (body: ItemBody & { title: string }) => void,
) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [employer, setEmployer] = useState(item?.employer ?? '');
  const [start, setStart] = useState(item === null ? '' : monthValue(item.start));
  const [end, setEnd] = useState(item === null ? '' : monthValue(item.end));
  const [kind, setKind] = useState<Kind>(item?.kind ?? 'role');
  const [current, setCurrent] = useState(item?.isCurrent ?? false);
  const [local, setLocal] = useState<Record<string, string>>({});
  const errors = { ...fieldErrors(issues), ...local };

  const save = () => {
    const s = dateFromInput(start);
    const e = current ? null : dateFromInput(end);
    const bad: Record<string, string> = {};
    if (s === 'invalid') bad.start = 'Enter a month and year as 2021-03, or a year as 2021.';
    if (e === 'invalid') bad.end = 'Enter a month and year as 2021-03, or a year as 2021.';
    setLocal(bad);
    if (s === 'invalid' || e === 'invalid') return;
    onSave({
      title: title.trim(),
      kind,
      employer: employer.trim() === '' ? null : employer.trim(),
      start: s,
      end: e,
      isCurrent: current,
    });
  };

  return {
    kind,
    setKind,
    title,
    setTitle,
    employer,
    setEmployer,
    start,
    setStart,
    end,
    setEnd,
    current,
    setCurrent,
    errors,
    save,
  };
}

export function ItemSheet({
  visible,
  item,
  pending,
  issues,
  onSave,
  onClose,
}: {
  readonly visible: boolean;
  readonly item: ExperienceItem | null;
  readonly pending: boolean;
  readonly issues: Parameters<typeof fieldErrors>[0];
  readonly onSave: (body: ItemBody & { title: string }) => void;
  readonly onClose: () => void;
}) {
  const f = useItemForm(item, issues, onSave);
  return (
    <Sheet
      visible={visible}
      title={
        item === null ? 'Add a role, project or school' : `Edit ${KIND_TEXT[item.kind] ?? 'role'}`
      }
      onClose={onClose}
    >
      <Stack gap="3">
        <RadioGroup
          legend="Kind"
          options={KINDS}
          value={f.kind}
          onChange={(v) => {
            const k = KINDS.find((o) => o.value === v);
            if (k !== undefined) f.setKind(k.value);
          }}
        />
        <Field label="Title" error={f.errors.title} required>
          <Input testID="item-title" value={f.title} onChangeText={f.setTitle} />
        </Field>
        <Field label="Employer, school or group">
          <Input value={f.employer} onChangeText={f.setEmployer} />
        </Field>
        <Field label="Start" hint={DATE_HINT} error={f.errors.start}>
          <Input value={f.start} onChangeText={f.setStart} autoCapitalize="none" />
        </Field>
        <Switch label="I still do this" checked={f.current} onChange={f.setCurrent} />
        {f.current ? null : (
          <Field label="End" hint={DATE_HINT} error={f.errors.end}>
            <Input value={f.end} onChangeText={f.setEnd} autoCapitalize="none" />
          </Field>
        )}
        <Button testID="item-save" pending={pending} onPress={f.save}>
          Save
        </Button>
      </Stack>
    </Sheet>
  );
}
