/**
 * T-907 acceptance criterion 1 as data: every value export of `packages/ui/src/index.ts` and what the
 * app has for it. `parity.test.ts` fails when web gains an export that is not here, and when a row
 * marked built has no export in `./index`. Mirrors the table in docs/design/T-907.md section 2.
 *
 * kind: `same` (same name, native body), `native` (a native pattern replaces it), `none` (no native
 * equivalent, with the reason) or `shared` (pure code that moves to a shared package).
 * `part` is the T-907 part that builds it: 2 and 3 are the PRs of this item, `built` once it exists.
 */
export type ParityKind = 'same' | 'native' | 'none' | 'shared';

export interface ParityRow {
  readonly kind: ParityKind;
  /** The native export that stands in for it, when its name differs. */
  readonly native?: string;
  readonly reason?: string;
  readonly status: 'built' | 'part-2b' | 'part-3';
}

const built = (kind: ParityKind = 'same', native?: string): ParityRow => ({
  kind,
  status: 'built',
  ...(native === undefined ? {} : { native }),
});
const later = (
  status: 'part-2b' | 'part-3',
  kind: ParityKind = 'same',
  native?: string,
): ParityRow => ({ kind, status, ...(native === undefined ? {} : { native }) });
const none = (reason: string): ParityRow => ({ kind: 'none', reason, status: 'built' });

export const PARITY: Readonly<Record<string, ParityRow>> = {
  cx: none('Class-name helper. Native styles are objects; there are no class names.'),
  Button: built(),
  IconButton: built(),
  Card: built(),
  Badge: built(),
  EmptyState: built(),
  ErrorState: built(),
  LoadingState: built(),
  Skeleton: built(),
  SkipLink: none(
    'Skip links serve keyboard users on a page; a native screen reads from its header and VoiceOver and TalkBack have heading navigation.',
  ),
  VisuallyHidden: none(
    'accessibilityLabel and accessibilityHint on the element itself do its job; a hidden text node would be read out of order.',
  ),
  AlertIcon: built(),
  CheckIcon: built(),
  ChevronDownIcon: built(),
  ChevronLeftIcon: built(),
  CloseIcon: built(),
  ExternalIcon: built(),
  InfoIcon: built(),
  MenuIcon: built(),
  SpinnerIcon: built(),
  Page: built(),
  Section: built(),
  Stack: built(),
  Cluster: built(),
  Grid: built(),
  PageHeader: built(),
  ShellFrame: later('part-3', 'native', 'tab bar'),
  NavDrawer: later('part-3', 'native', 'the More tab'),
  AccountMenu: later('part-3'),
  initialsOf: later('part-3', 'shared'),
  ActionForm: later('part-3', 'native', 'useAction (packages/app-client, T-904)'),
  Field: later('part-2b'),
  ErrorSummary: later('part-2b'),
  FormErrorsContext: later('part-2b'),
  fieldId: later('part-2b'),
  fieldErrorsFrom: later('part-3', 'shared'),
  Input: later('part-2b'),
  Textarea: later('part-2b'),
  Select: later('part-3', 'native', 'picker sheet'),
  Checkbox: later('part-2b'),
  RadioGroup: later('part-2b'),
  Switch: later('part-2b'),
  FilterBar: later('part-3', 'native', 'chips plus a filter sheet'),
  InlineStatus: later('part-2b'),
  Dialog: later('part-3', 'native', 'bottom sheet'),
  DialogPanel: later('part-3', 'native', 'bottom sheet'),
  ConfirmDialog: later('part-3', 'native', 'system alert'),
  ToastRegion: later('part-2b'),
  ToastView: later('part-2b'),
  useToast: later('part-2b'),
  Board: later('part-3', 'native', 'column pager'),
  BoardCard: later('part-3', 'native', 'column pager'),
  DataTable: later('part-3', 'native', 'card list'),
  Tabs: later('part-2b'),
  LinkTabs: later('part-3', 'native', 'segmented control'),
  Pagination: later('part-3', 'native', 'load more'),
  StatTile: later('part-2b'),
  StatGroup: later('part-2b'),
  SkeletonText: later('part-2b'),
  SkeletonCard: later('part-2b'),
  SkeletonTable: later('part-2b'),
  SkeletonBoard: later('part-2b'),
  LoadingRegion: later('part-2b'),
};
