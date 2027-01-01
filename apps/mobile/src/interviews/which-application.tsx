import { loadApplications } from '@autopilot/app-client/applications';
import { keyOf, useQuery } from '../data';
import { Button, Stack, Text } from '../ui';

/** Most applications offered at once: the newest first, as the API lists them. */
const MAX_CHOICES = 8;

/**
 * T-847 AC 1: an interview the matcher was not sure about asks which application it is. One tap
 * links it, and the prep pack starts building (the same call as web's "Which application is this?").
 */
export function WhichApplication({
  itemId,
  disabled,
  pending,
  onLink,
}: {
  readonly itemId: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onLink: (applicationId: string) => void;
}) {
  const apps = useQuery(keyOf('applications.list', {}), loadApplications);
  const { state } = apps;
  return (
    <Stack gap="2" testID={`interview-which-${itemId}`}>
      <Text variant="lg" bold accessibilityRole="header">
        Which application is this?
      </Text>
      {state.status === 'loading' ? (
        <Text color="textMuted">Loading your applications…</Text>
      ) : null}
      {state.status === 'error' ? (
        <Text accessibilityRole="alert">
          We could not load your applications. Nothing was changed.
        </Text>
      ) : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <Text color="textMuted">
          You have no applications yet. Once you apply somewhere, you can link this interview.
        </Text>
      ) : null}
      {state.status === 'ready'
        ? state.data.slice(0, MAX_CHOICES).map((a) => (
            <Button
              key={a.id}
              variant="secondary"
              testID={`interview-link-app-${itemId}-${a.id}`}
              pending={pending}
              disabled={disabled}
              onPress={() => {
                onLink(a.id);
              }}
            >
              {`${a.company}: ${a.title}`}
            </Button>
          ))
        : null}
    </Stack>
  );
}
