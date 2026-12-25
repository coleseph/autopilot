/**
 * T-907 acceptance criterion 1 as data: every value export of `packages/ui/src/index.ts` and what the
 * app has for it. `parity.test.ts` fails when web gains an export that is not here, and when a row
 * marked built has no export in `./index`. Mirrors the table in docs/design/T-907.md section 2.
 *
 * kind: `same` (same name, native body), `native` (a native pattern replaces it), `none` (no native
 * equivalent, with the reason) or `shared` (pure code that moves to a shared package).
 */
export type ParityKind = 'same' | 'native' | 'none' | 'shared';

export interface ParityRow {
  readonly kind: ParityKind;
  readonly reason?: string;
  /** The native exports that stand in for it when they are not named like the web export. */
  readonly exports?: readonly string[];
  readonly status: 'built';
}

const built = (kind: ParityKind = 'same', exports?: readonly string[]): ParityRow => ({
  kind,
  status: 'built',
  ...(exports === undefined ? {} : { exports }),
});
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
  ShellFrame: built('native', ['tabBarScreenOptions', 'useTabBarOptions']),
  NavDrawer: built('native', ['MoreList']),
  AccountMenu: built(),
  initialsOf: built('shared'),
  ActionForm: built('native', ['useAction']),
  Field: built(),
  ErrorSummary: built(),
  FormErrorsContext: built(),
  fieldId: built(),
  fieldErrorsFrom: built('shared'),
  Input: built(),
  Textarea: built(),
  Select: built('native'),
  Checkbox: built(),
  RadioGroup: built(),
  Switch: built(),
  FilterBar: built('native'),
  InlineStatus: built(),
  Dialog: built('native'),
  DialogPanel: built('native'),
  ConfirmDialog: built('native'),
  ToastRegion: built(),
  ToastView: built(),
  useToast: built(),
  Board: built('native'),
  BoardCard: built('native'),
  DataTable: built('native'),
  Tabs: built(),
  LinkTabs: built('native'),
  Pagination: built('native'),
  StatTile: built(),
  StatGroup: built(),
  SkeletonText: built(),
  SkeletonCard: built(),
  SkeletonTable: built(),
  SkeletonBoard: built(),
  LoadingRegion: built(),
};
