import type { Autonomy, Profile } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface ProfileCtx {
  userId: string;
  traceId: string;
  /** Provider session id of the web request (CO-22); audited on autonomy changes. */
  sessionId?: string;
}

export interface CreateProfileInput {
  name: string;
  autonomy?: Exclude<Autonomy, 'auto'> | undefined;
  dailyCap?: number | undefined;
  weeklyCap?: number | undefined;
  fitThreshold?: number | undefined;
  contactEmailOverride?: string | undefined;
  titles?: TitleInput[] | undefined;
}

export interface TitleInput {
  titleId: string;
  seniorityLevelId?: string | null | undefined;
  priority?: number | null | undefined;
}

export interface UpdateProfileInput {
  name?: string | undefined;
  autonomy?: Autonomy | null | undefined;
  dailyCap?: number | null | undefined;
  weeklyCap?: number | null | undefined;
  fitThreshold?: number | null | undefined;
  contactEmailOverride?: string | null | undefined;
}

export interface ResolvedView {
  settings: { autonomy: Autonomy; dailyCap: number; weeklyCap: number; fitThreshold: number };
  allowance: { day: number; week: number };
  intents: {
    key: string;
    rule: 'account_only' | 'profile_overridable' | 'user_only';
    kind: 'account' | 'profile_override' | 'user_answer' | 'pack' | 'compose' | 'needs_you';
    reason?: string;
  }[];
  ignoredOverrides: string[];
}

/** The seam routes use (docs/design/T-202.md section 9); tests inject a fake, production uses createProfilesService. */
export interface ProfilesService {
  owns(tx: UserTx, userId: string, profileId: string): Promise<boolean>;
  list(tx: UserTx, userId: string, includeArchived: boolean): Promise<Profile[]>;
  get(tx: UserTx, userId: string, profileId: string): Promise<Profile>;
  create(tx: UserTx, c: ProfileCtx, input: CreateProfileInput): Promise<Profile>;
  update(tx: UserTx, c: ProfileCtx, profileId: string, input: UpdateProfileInput): Promise<Profile>;
  duplicate(tx: UserTx, c: ProfileCtx, profileId: string): Promise<Profile>;
  archive(tx: UserTx, c: ProfileCtx, profileId: string): Promise<Profile>;
  makeDefault(tx: UserTx, c: ProfileCtx, profileId: string): Promise<Profile>;
  putTitles(tx: UserTx, c: ProfileCtx, profileId: string, titles: TitleInput[]): Promise<Profile>;
  putOverride(
    tx: UserTx,
    c: ProfileCtx,
    profileId: string,
    intentKey: string,
    value: string,
  ): Promise<{ intentKey: string; confirmedAt: string }>;
  deleteOverride(
    tx: UserTx,
    c: ProfileCtx,
    profileId: string,
    intentKey: string,
  ): Promise<{ deleted: boolean }>;
  resolved(tx: UserTx, userId: string, profileId: string, now: Date): Promise<ResolvedView>;
}
