/** Where a fact came from (T-922): the resume text around it, while the staged text still exists. */
import { experienceFactSource } from '@autopilot/contracts';
import type { ExperienceFact } from '@autopilot/contracts';
import { loadFactSource, type FactSource } from '@autopilot/app-client/experience';
import { keyOf, useQuery } from '../data';
import { StateView, stateKindFor } from '../shell/state-view';
import { Sheet, Stack, Text } from '../ui';

export function SourceSheet({
  fact,
  onClose,
}: {
  readonly fact: ExperienceFact;
  readonly onClose: () => void;
}) {
  const query = useQuery(keyOf(experienceFactSource.id, { factId: fact.id }), (call) =>
    loadFactSource(call, fact.id),
  );
  const { state } = query;
  return (
    <Sheet visible title="Where this came from" onClose={onClose}>
      {state.status === 'loading' ? <StateView kind="loading" /> : null}
      {state.status === 'error' ? (
        <StateView
          kind={stateKindFor(state.reason, state.offline) ?? 'error'}
          traceId={state.traceId}
          onRetry={query.refresh}
        />
      ) : null}
      {state.status === 'ready' ? <Body source={state.data} /> : null}
    </Sheet>
  );
}

function Body({ source }: { readonly source: FactSource }) {
  if (source.status === 'expired')
    return (
      <Text testID="source-expired">
        The resume text is kept for 24 hours after an import, so it is no longer available. The fact
        stays in your bank.
      </Text>
    );
  return (
    <Stack gap="2">
      <Text testID="source-quote">
        {source.before}
        <Text bold>{source.quote}</Text>
        {source.after}
      </Text>
    </Stack>
  );
}
