import type { InterviewItem, PrepPack, PrepStory } from '@autopilot/contracts';
import type { PageRequest } from '../routing/paging';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface InterviewResult {
  readonly itemId: string;
  readonly status: InterviewItem['status'];
}

/** The seam routes use (T-506); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface InterviewsService {
  owns(tx: UserTx, userId: string, itemId: string): Promise<boolean>;
  /** Up to `page.limit + 1` rows from `page.offset`; the route trims and makes the cursor. */
  list(tx: UserTx, userId: string, page: PageRequest): Promise<InterviewItem[]>;
  schedule(tx: UserTx, userId: string, itemId: string, scheduledAt: Date): Promise<InterviewResult>;
  /** T-847: link the item to one of the person's applications and start its prep pack. */
  link(tx: UserTx, userId: string, itemId: string, applicationId: string): Promise<InterviewResult>;
  /** T-845: the person says what kind of interview this is. */
  setKind(
    tx: UserTx,
    userId: string,
    itemId: string,
    kind: NonNullable<InterviewItem['kind']>,
  ): Promise<InterviewResult>;
  thankYou(tx: UserTx, userId: string, itemId: string): Promise<InterviewResult>;
  dismiss(tx: UserTx, userId: string, itemId: string): Promise<InterviewResult>;
  /** T-601: the item's prep pack, with the user's visible stories. */
  prepPack(tx: UserTx, userId: string, itemId: string): Promise<PrepPack>;
  /** T-601: rebuild the pack for a stage; rate limited per item (design §2). */
  regeneratePrepPack(
    tx: UserTx,
    userId: string,
    itemId: string,
    stage: PrepPack['stage'],
  ): Promise<{ itemId: string; status: 'building' }>;
  ownsStory(tx: UserTx, userId: string, storyId: string): Promise<boolean>;
  editStory(tx: UserTx, userId: string, storyId: string, edit: StoryEditBody): Promise<PrepStory>;
  hideStory(
    tx: UserTx,
    userId: string,
    storyId: string,
  ): Promise<{ storyId: string; hidden: true }>;
}

export interface StoryEditBody {
  readonly title?: string | undefined;
  readonly situation?: string | null | undefined;
  readonly task?: string | null | undefined;
  readonly action?: string | undefined;
  readonly result?: string | null | undefined;
}
