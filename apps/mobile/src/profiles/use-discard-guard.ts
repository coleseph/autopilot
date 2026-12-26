import { useEffect } from 'react';
import { useNavigation } from 'expo-router';
import { ConfirmDialog } from '../ui';

/**
 * Leaving a changed form asks first (T-921 D5, AC 3). It listens to the navigator's `beforeRemove`,
 * which the header back, the Android system back and the iOS swipe all raise. Confirming dispatches
 * the removal that was stopped. A clean form, a saving form and a just-saved form pass `dirty` false.
 */
/** The part of the navigator this hook uses; the navigation library's own types are not a dependency here. */
interface Removable {
  readonly addListener: (
    name: 'beforeRemove',
    listener: (event: {
      readonly preventDefault: () => void;
      readonly data: { readonly action: unknown };
    }) => void,
  ) => () => void;
  readonly dispatch: (action: unknown) => void;
}

export function useDiscardGuard(dirty: boolean): void {
  const navigation = useNavigation<Removable>();
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (!dirty) return;
        event.preventDefault();
        void ConfirmDialog({
          title: 'Discard changes?',
          message: 'You have changes that are not saved.',
          confirmLabel: 'Discard',
          destructive: true,
        }).then((discard) => {
          if (discard) navigation.dispatch(event.data.action);
        });
      }),
    [navigation, dirty],
  );
}
