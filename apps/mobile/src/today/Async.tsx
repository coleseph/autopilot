/**
 * One read on a screen (T-916): loading, the data, or the closed error text with the server's
 * reference (screen definition of done, items 3 and 7). Data that is on screen while the app is
 * offline stays, marked as old.
 */
import type { ReactNode } from 'react';
import type { FailureReason } from '@autopilot/app-client';
import { RESOLVE_FAILURE_TEXT } from '@autopilot/app-client/needs-you';
import { referenceOf, type Query } from '../data';
import { ErrorState, LoadingRegion, LoadingState, Text } from '../ui';

export function failureText(reason: FailureReason): string {
  // A read cannot conflict, so `limit_reached` here means the API is rate limiting this phone.
  if (reason === 'limit_reached') return 'Too many requests right now. Try again in a moment.';
  return RESOLVE_FAILURE_TEXT[reason];
}

export function Async<T>({
  query,
  loadingLabel,
  errorTitle,
  children,
}: {
  readonly query: Query<T>;
  readonly loadingLabel: string;
  readonly errorTitle: string;
  readonly children: (data: T) => ReactNode;
}) {
  const { state } = query;
  if (state.status === 'loading')
    return (
      <LoadingRegion label={loadingLabel}>
        <LoadingState label={loadingLabel} />
      </LoadingRegion>
    );
  if (state.status === 'error')
    return (
      <ErrorState
        title={errorTitle}
        description={failureText(state.reason)}
        reference={referenceOf(state.traceId)}
        onRetry={query.refresh}
      />
    );
  return (
    <>
      {state.old ? (
        <Text variant="sm" color="textMuted">
          You are offline. This is what we last loaded.
        </Text>
      ) : null}
      {children(state.data)}
    </>
  );
}
