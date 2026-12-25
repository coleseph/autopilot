import { useState } from 'react';
import { STAGE_LABEL, STAGE_ORDER, isStage } from '@autopilot/app-client/interviews';
import type { PrepPack } from '@autopilot/contracts';
import { Button, Field, Select, Stack, Text } from '../ui';

/** Rebuild for another stage. Edited stories are kept; the daily limit is told, not hidden. */
export function Rebuild({
  pack,
  disabled,
  pending,
  onRebuild,
}: {
  readonly pack: PrepPack;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onRebuild: (stage: PrepPack['stage']) => void;
}) {
  const [stage, setStage] = useState(pack.stage);
  const building = pack.status === 'building';
  return (
    <Stack gap="2">
      <Field label="Interview stage">
        <Select
          options={STAGE_ORDER.map((s) => ({ value: s, label: STAGE_LABEL[s] }))}
          value={stage}
          sheetTitle="Interview stage"
          onChange={(v) => {
            if (isStage(v)) setStage(v);
          }}
        />
      </Field>
      <Text color="textMuted">
        Rebuilding keeps every story you edited. You can rebuild 3 times a day.
      </Text>
      <Button
        variant="secondary"
        testID="prep-rebuild"
        pending={pending}
        disabled={disabled || building}
        onPress={() => {
          onRebuild(stage);
        }}
      >
        {building ? 'Rebuilding…' : 'Rebuild for this stage'}
      </Button>
    </Stack>
  );
}
