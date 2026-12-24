import { AppError, type Profile } from '@autopilot/contracts';
import { isAccountPlusAddress, MAX_ACTIVE_PROFILES, MAX_TITLES_PER_PROFILE } from '@autopilot/core';
import {
  auditEvents,
  profileAnswerOverrides,
  profilePreferences,
  profileResumeVariants,
  profiles,
  profileTitles,
  questionIntents,
  titleCatalog,
  users,
  type Tx,
  requestMatchRefresh,
} from '@autopilot/db';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { EmailReuse } from '../abuse/email-reuse.js';
import { mapDbError } from './errors';
import { resolvedView } from './resolved';
import type {
  CreateProfileInput,
  ProfileCtx,
  ProfilesService,
  TitleInput,
  UpdateProfileInput,
} from './types';

type ProfileRow = typeof profiles.$inferSelect;

/** The routing layer hands services the open RLS-scoped transaction; this is the one place it is narrowed. */
const db = (tx: UserTx): Tx => tx as Tx;

const field = (path: string, code: string) => [{ path, code }];

async function audit(
  tx: Tx,
  c: ProfileCtx,
  action: string,
  profileId: string,
  opts: { session?: boolean } = {},
): Promise<void> {
  await tx.insert(auditEvents).values({
    userId: c.userId,
    actor: `user:${c.userId}`,
    action,
    targetType: 'profile',
    targetId: profileId,
    traceId: c.traceId,
    // CO-22: granting and revoking Auto carry the session, so both correlate per session.
    ...(opts.session && c.sessionId !== undefined ? { sessionId: c.sessionId } : {}),
  });
}

/** Serializes profile-count and default changes per user (concurrent create at the limit yields one 409). */
async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`profiles:${userId}`}, 0))`);
}

async function loadRow(tx: Tx, userId: string, id: string): Promise<ProfileRow> {
  const [row] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.id, id), eq(profiles.userId, userId)));
  if (!row) throw new AppError('not_found', 'Not found');
  return row;
}

async function toProfile(tx: Tx, row: ProfileRow): Promise<Profile> {
  // One query at a time: a transaction has one client (T-807).
  const titles = await tx
    .select()
    .from(profileTitles)
    .where(eq(profileTitles.profileId, row.id))
    .orderBy(asc(profileTitles.priority), asc(profileTitles.createdAt));
  const variants = await tx
    .select()
    .from(profileResumeVariants)
    .where(eq(profileResumeVariants.profileId, row.id))
    .orderBy(asc(profileResumeVariants.createdAt));
  const ids = titles.flatMap((t) => (t.titleId ? [t.titleId] : []));
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const found = await tx
      .select({ id: titleCatalog.id, title: titleCatalog.title })
      .from(titleCatalog)
      .where(inArray(titleCatalog.id, ids));
    for (const f of found) names.set(f.id, f.title);
  }
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    autonomy: row.autonomy as Profile['autonomy'],
    dailyCap: row.dailyCap,
    weeklyCap: row.weeklyCap,
    fitThreshold: row.fitThreshold,
    contactEmailOverride: row.contactEmailOverride,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    titles: titles.flatMap((t) =>
      t.titleId
        ? [
            {
              titleId: t.titleId,
              title: names.get(t.titleId) ?? '',
              seniorityLevelId: t.seniorityLevelId,
              priority: t.priority,
            },
          ]
        : [],
    ),
    resumeVariants: variants.map((v) => ({ id: v.id, label: v.label, isPrimary: v.isPrimary })),
  };
}

async function activeProfiles(tx: Tx, userId: string): Promise<ProfileRow[]> {
  return tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.userId, userId), isNull(profiles.archivedAt)))
    .orderBy(asc(profiles.createdAt), asc(profiles.id));
}

async function checkContactEmail(tx: Tx, userId: string, email: string | null | undefined) {
  if (!email) return;
  const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (!u || !isAccountPlusAddress(u.email, email))
    throw new AppError(
      'invalid_request',
      'Contact email must be a plus-address of the account email',
      field('contactEmailOverride', 'not_account_plus_address'),
    );
}

function titleRows(userId: string, profileId: string, titles: TitleInput[]) {
  const ids = titles.map((t) => t.titleId);
  if (new Set(ids).size !== ids.length)
    throw new AppError('invalid_request', 'Duplicate title', field('titles', 'duplicate_title'));
  if (titles.length > MAX_TITLES_PER_PROFILE)
    throw new AppError('invalid_request', 'Too many titles', field('titles', 'too_many'));
  return titles.map((t, i) => ({
    userId,
    profileId,
    titleId: t.titleId,
    seniorityLevelId: t.seniorityLevelId ?? null,
    priority: t.priority ?? i,
  }));
}

/** Order-insensitive identity of a profile's titles, for T-705's "unchanged save" check. */
function titleKey(
  rows: readonly {
    titleId: string | null;
    seniorityLevelId: string | null;
    priority: number | null;
  }[],
): string {
  return rows
    .map((r) => `${r.titleId ?? ''}:${r.seniorityLevelId ?? ''}:${String(r.priority ?? '')}`)
    .sort()
    .join('|');
}

async function uniqueCopyName(tx: Tx, userId: string, base: string): Promise<string> {
  const names = new Set((await activeProfiles(tx, userId)).map((p) => p.name.toLowerCase()));
  const first = `${base} (copy)`.slice(0, 80);
  if (!names.has(first.toLowerCase())) return first;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base.slice(0, 70)} (copy ${n})`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  throw new AppError('conflict', 'Too many copies of this profile');
}

async function findIntent(tx: Tx, key: string) {
  const rows = await tx.select().from(questionIntents).where(eq(questionIntents.key, key));
  const latest = rows.sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
  if (!latest) throw new AppError('not_found', 'Unknown question intent');
  return latest;
}

async function create(tx: Tx, c: ProfileCtx, input: CreateProfileInput): Promise<Profile> {
  await lockUser(tx, c.userId);
  const active = await activeProfiles(tx, c.userId);
  if (active.length >= MAX_ACTIVE_PROFILES)
    throw new AppError('conflict', `At most ${MAX_ACTIVE_PROFILES} active profiles`);
  await checkContactEmail(tx, c.userId, input.contactEmailOverride);
  const [row] = await tx
    .insert(profiles)
    .values({
      userId: c.userId,
      name: input.name,
      isDefault: !active.some((p) => p.isDefault),
      autonomy: input.autonomy ?? null,
      dailyCap: input.dailyCap ?? null,
      weeklyCap: input.weeklyCap ?? null,
      fitThreshold: input.fitThreshold ?? null,
      contactEmailOverride: input.contactEmailOverride ?? null,
    })
    .returning();
  if (!row) throw new Error('profile insert returned no row');
  if (input.titles?.length)
    await tx.insert(profileTitles).values(titleRows(c.userId, row.id, input.titles));
  await tx.insert(profilePreferences).values({ userId: c.userId, profileId: row.id });
  await requestMatchRefresh(tx, c.userId, [row.id]);
  await audit(tx, c, 'profile.created', row.id);
  return toProfile(tx, row);
}

async function update(tx: Tx, c: ProfileCtx, id: string, input: UpdateProfileInput) {
  const before = await loadRow(tx, c.userId, id);
  if (before.archivedAt) throw new AppError('conflict', 'Profile is archived');
  await checkContactEmail(tx, c.userId, input.contactEmailOverride);
  const patch = Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as Partial<typeof profiles.$inferInsert>;
  const [row] =
    Object.keys(patch).length === 0
      ? [before]
      : await tx
          .update(profiles)
          .set(patch)
          .where(and(eq(profiles.id, id), eq(profiles.userId, c.userId)))
          .returning();
  if (!row) throw new AppError('not_found', 'Not found');
  await audit(tx, c, 'profile.updated', id);
  if (input.autonomy !== undefined && input.autonomy !== before.autonomy)
    await audit(tx, c, 'profile.autonomy_changed', id, { session: true });
  return toProfile(tx, row);
}

async function duplicate(tx: Tx, c: ProfileCtx, id: string): Promise<Profile> {
  await lockUser(tx, c.userId);
  const src = await loadRow(tx, c.userId, id);
  if ((await activeProfiles(tx, c.userId)).length >= MAX_ACTIVE_PROFILES)
    throw new AppError('conflict', `At most ${MAX_ACTIVE_PROFILES} active profiles`);
  const [copy] = await tx
    .insert(profiles)
    .values({
      userId: c.userId,
      name: await uniqueCopyName(tx, c.userId, src.name),
      isDefault: false,
      // Enabling Auto needs step-up per profile, so a copy never inherits it.
      autonomy: src.autonomy === 'auto' ? 'one_tap' : src.autonomy,
      dailyCap: src.dailyCap,
      weeklyCap: src.weeklyCap,
      fitThreshold: src.fitThreshold,
      contactEmailOverride: src.contactEmailOverride,
    })
    .returning();
  if (!copy) throw new Error('profile insert returned no row');
  await copyChildren(tx, c.userId, src.id, copy.id);
  await requestMatchRefresh(tx, c.userId, [copy.id]);
  await audit(tx, c, 'profile.duplicated', copy.id);
  return toProfile(tx, copy);
}

async function copyChildren(tx: Tx, userId: string, from: string, to: string): Promise<void> {
  // One query at a time: a transaction has one client (T-807).
  const titles = await tx.select().from(profileTitles).where(eq(profileTitles.profileId, from));
  const variants = await tx
    .select()
    .from(profileResumeVariants)
    .where(eq(profileResumeVariants.profileId, from));
  const prefs = await tx
    .select()
    .from(profilePreferences)
    .where(eq(profilePreferences.profileId, from));
  const overrides = await tx
    .select()
    .from(profileAnswerOverrides)
    .where(eq(profileAnswerOverrides.profileId, from));
  if (titles.length)
    await tx.insert(profileTitles).values(
      titles.map((t) => ({
        userId,
        profileId: to,
        titleId: t.titleId,
        seniorityLevelId: t.seniorityLevelId,
        priority: t.priority,
      })),
    );
  if (variants.length)
    await tx.insert(profileResumeVariants).values(
      variants.map((v) => ({
        userId,
        profileId: to,
        fileId: v.fileId,
        label: v.label,
        isPrimary: v.isPrimary,
      })),
    );
  const prefValues = Object.fromEntries(
    Object.entries(prefs[0] ?? {}).filter(
      ([k]) => !['id', 'profileId', 'userId', 'createdAt', 'updatedAt'].includes(k),
    ),
  );
  await tx.insert(profilePreferences).values({ ...prefValues, userId, profileId: to });
  if (overrides.length)
    await tx.insert(profileAnswerOverrides).values(
      overrides.map((o) => ({
        userId,
        profileId: to,
        intentId: o.intentId,
        value: o.value, // plain values only; enc_value is always null (S3 intents are account-only)
        confirmedAt: o.confirmedAt,
      })),
    );
}

async function archive(tx: Tx, c: ProfileCtx, id: string): Promise<Profile> {
  await lockUser(tx, c.userId);
  const row = await loadRow(tx, c.userId, id);
  if (row.archivedAt) return toProfile(tx, row);
  const others = (await activeProfiles(tx, c.userId)).filter((p) => p.id !== id);
  if (others.length === 0)
    throw new AppError('conflict', 'The last active profile cannot be archived');
  const [archived] = await tx
    .update(profiles)
    .set({ archivedAt: new Date(), isDefault: false })
    .where(eq(profiles.id, id))
    .returning();
  if (row.isDefault && others[0])
    await tx.update(profiles).set({ isDefault: true }).where(eq(profiles.id, others[0].id));
  await audit(tx, c, 'profile.archived', id);
  return toProfile(tx, archived ?? row);
}

async function makeDefault(tx: Tx, c: ProfileCtx, id: string): Promise<Profile> {
  await lockUser(tx, c.userId);
  const row = await loadRow(tx, c.userId, id);
  if (row.archivedAt) throw new AppError('conflict', 'Profile is archived');
  await tx
    .update(profiles)
    .set({ isDefault: false })
    .where(and(eq(profiles.userId, c.userId), eq(profiles.isDefault, true)));
  const [updated] = await tx
    .update(profiles)
    .set({ isDefault: true })
    .where(eq(profiles.id, id))
    .returning();
  await audit(tx, c, 'profile.default_changed', id);
  return toProfile(tx, updated ?? row);
}

async function putTitles(tx: Tx, c: ProfileCtx, id: string, titles: TitleInput[]) {
  const row = await loadRow(tx, c.userId, id);
  const rows = titleRows(c.userId, id, titles);
  const before = await tx.select().from(profileTitles).where(eq(profileTitles.profileId, id));
  await tx.delete(profileTitles).where(eq(profileTitles.profileId, id));
  if (rows.length) await tx.insert(profileTitles).values(rows);
  if (titleKey(before) !== titleKey(rows)) await requestMatchRefresh(tx, c.userId, [id]);
  await audit(tx, c, 'profile.titles_changed', id);
  return toProfile(tx, row);
}

async function putOverride(tx: Tx, c: ProfileCtx, id: string, key: string, value: string) {
  await loadRow(tx, c.userId, id);
  const intent = await findIntent(tx, key);
  if (intent.inheritanceRule !== 'profile_overridable')
    throw new AppError(
      'invalid_request',
      'This question is answered the same way for every profile',
      field('intentKey', 'not_overridable'),
    );
  const confirmedAt = new Date();
  await tx
    .insert(profileAnswerOverrides)
    .values({ userId: c.userId, profileId: id, intentId: intent.id, value, confirmedAt })
    .onConflictDoUpdate({
      target: [profileAnswerOverrides.profileId, profileAnswerOverrides.intentId],
      set: { value, confirmedAt },
    });
  await audit(tx, c, 'profile.override_set', id);
  return { intentKey: key, confirmedAt: confirmedAt.toISOString() };
}

async function deleteOverride(tx: Tx, c: ProfileCtx, id: string, key: string) {
  await loadRow(tx, c.userId, id);
  const intent = await findIntent(tx, key);
  const gone = await tx
    .delete(profileAnswerOverrides)
    .where(
      and(eq(profileAnswerOverrides.profileId, id), eq(profileAnswerOverrides.intentId, intent.id)),
    )
    .returning({ id: profileAnswerOverrides.id });
  if (gone.length) await audit(tx, c, 'profile.override_deleted', id);
  return { deleted: gone.length > 0 };
}

/** Wraps a body so constraint violations become API errors instead of 500s. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) throw err;
    return mapDbError(err);
  }
}

export interface ProfilesServiceOptions {
  /** CO-24 (AB-06): fingerprints a profile's contact email. Absent (tests): no signal. */
  readonly emailReuse?: Pick<EmailReuse, 'contact'>;
}

export function createProfilesService(opts: ProfilesServiceOptions = {}): ProfilesService {
  const reuse = opts.emailReuse;
  /** After a save that set or cleared the contact email; a failure never fails the save. */
  const fingerprint = async (tx: UserTx, userId: string, p: Profile): Promise<Profile> => {
    await reuse?.contact(db(tx), userId, p.id, p.contactEmailOverride ?? null);
    return p;
  };
  return {
    owns: async (tx, userId, id) => {
      const rows = await db(tx)
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.id, id), eq(profiles.userId, userId)));
      return rows.length > 0;
    },
    list: async (tx, userId, includeArchived) => {
      const rows = await db(tx)
        .select()
        .from(profiles)
        .where(
          includeArchived
            ? eq(profiles.userId, userId)
            : and(eq(profiles.userId, userId), isNull(profiles.archivedAt)),
        )
        .orderBy(asc(profiles.createdAt), asc(profiles.id));
      const out: Profile[] = [];
      for (const r of rows) out.push(await toProfile(db(tx), r)); // one at a time (T-807)
      return out;
    },
    get: async (tx, userId, id) => toProfile(db(tx), await loadRow(db(tx), userId, id)),
    create: (tx, c, input) =>
      guard(async () => fingerprint(tx, c.userId, await create(db(tx), c, input))),
    update: (tx, c, id, input) =>
      guard(async () => {
        const p = await update(db(tx), c, id, input);
        return input.contactEmailOverride === undefined ? p : fingerprint(tx, c.userId, p);
      }),
    duplicate: (tx, c, id) =>
      guard(async () => fingerprint(tx, c.userId, await duplicate(db(tx), c, id))),
    archive: (tx, c, id) => guard(() => archive(db(tx), c, id)),
    makeDefault: (tx, c, id) => guard(() => makeDefault(db(tx), c, id)),
    putTitles: (tx, c, id, titles) => guard(() => putTitles(db(tx), c, id, titles)),
    putOverride: (tx, c, id, key, value) => guard(() => putOverride(db(tx), c, id, key, value)),
    deleteOverride: (tx, c, id, key) => guard(() => deleteOverride(db(tx), c, id, key)),
    resolved: async (tx, userId, id, now) =>
      resolvedView(db(tx), userId, await loadRow(db(tx), userId, id), now),
  };
}
