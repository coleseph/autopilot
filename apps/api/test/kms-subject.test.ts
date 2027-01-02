/**
 * CO-19 (TM-KEY-02): the `user_id` in every KMS encryption context on the request path is the
 * authenticated subject. Two layers:
 *
 * 1. A census. The TypeScript checker finds every call that reaches KMS and every call that returns
 *    a user key (apps, packages/inbox, packages/db, packages/core, packages/sending). Each one must be registered
 *    below with where its user id comes from. A new, unregistered site fails this test, and so
 *    does a registry entry whose site has gone, the way the authz matrix does for routes. For a
 *    site in `apps/api` whose user id is a parameter, every caller's argument is also checked: it
 *    must be the principal or a `userId` that is itself such a parameter, never the body,
 *    params, query or headers.
 * 2. Recording KMS. Each key service is run against a KMS that records its calls, and the context
 *    user must be the user argument.
 */
import { randomUUID } from 'node:crypto';
import {
  CredentialCipher,
  dekContext,
  ImportKeyService,
  LocalKms,
  UserKeyring,
  type StoredKey,
} from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { createNotificationsService } from '../src/notifications/service';
import { scan, type Site } from './kms-subject-scan';

/**
 * How a site gets its user id.
 *  - principal: a parameter, and in `apps/api` every caller passes the authenticated principal.
 *  - verified: read from a credential only after the credential was checked against its row.
 *  - row: the id of a database row the process itself owns (a job input, a stored subscription).
 *  - fresh: the user just created by this process.
 *  - bound: the id lives inside the key or reference (`UserKey`, `FieldRef`), whose own site is
 *    registered; this call can only use the user the key was made for.
 *  - guard: the CO-19 subject guard (routing/subject.ts) forwards its caller's own arguments
 *    unchanged, after refusing any user other than the request's subject. Callers are the sites
 *    registered here, so the guard adds no user id of its own.
 */
type Source = 'principal' | 'verified' | 'row' | 'fresh' | 'bound' | 'guard';

const R = (source: Source, why: string) => ({ source, why });
const REGISTRY: Record<string, { source: Source; why: string }> = {
  'apps/api/src/routing/subject.ts::sharedCopyKms>generateDataKey::KeyManagementService.generateDataKey':
    R(
      'guard',
      'the key of an employer copy names an organisation and a copy, never a user (ADR-0026 amendment); any other context is refused',
    ),
  'packages/sending/src/in-app-person.ts::sendInAppByPerson>userKey::UserKeyring.get': R(
    'principal',
    'applications.send passes uid(c)',
  ),
  'apps/api/src/files/service.ts::createFilesService>putServerObject>sealed::UserKey.encrypt': R(
    'bound',
    'the key comes from the caller, which fetched it with the principal (files routes use uid(c))',
  ),
  'apps/api/src/files/service.ts::createFilesService>getServerObject::UserKey.decrypt': R(
    'bound',
    'as putServerObject: the user key is the requester’s own',
  ),
  'apps/api/src/answers/resolved-answer.ts::openingAddresses>key::KeyProvider.get': R(
    'principal',
    'the review and copy sheet routes pass the principal’s user id (T-1014)',
  ),
  'apps/api/src/copy-sheet/service.ts::createCopySheetService>field>key::KeyProvider.get': R(
    'principal',
    'route passes the principal’s user id',
  ),
  'apps/api/src/auto-attempt/bundle.ts::buildBundle>key::KeyProvider.get': R(
    'verified',
    'userId comes from claimBundle, which matched the token hash to the attempt row',
  ),
  'apps/api/src/extension-send/service.ts::permit>key::KeyProvider.get': R(
    'verified',
    'PairedBrowser: browserOf(c) takes the user from the checked access token, never the request',
  ),
  'apps/api/src/extension-send/service.ts::redeem>key::KeyProvider.get': R('verified', 'as permit'),
  'apps/api/src/extension-send/service.ts::result>key::KeyProvider.get': R('verified', 'as permit'),
  'apps/api/src/applications/self-sent.ts::markSent>key::?.get': R(
    'principal',
    'the owner route (applicationOwner) passes the session user, who also owns the application (T-1021)',
  ),
  'apps/api/src/auto-attempt/service.ts::createAutoAttemptService>submitIntent>key::KeyProvider.get':
    R(
      'verified',
      'attempt user from peekAttempt, after the token hash matched (state bundle_served)',
    ),
  'apps/api/src/auto-attempt/service.ts::createAutoAttemptService>result>key::KeyProvider.get': R(
    'verified',
    'attempt user from peekAttempt, after the token hash matched (state submit_intent)',
  ),
  'apps/api/src/compose-integrations.ts::buildGmail>sealer>encrypt::CredentialCipher.encrypt': R(
    'bound',
    'the FieldRef is built by the Gmail connect service from the principal (see its site)',
  ),
  'apps/api/src/compose-integrations.ts::attachedFileReader>bytes::UserKeyring.get': R(
    'bound',
    'the reader loads the file row for (userId, fileId) and refuses a row of another user first',
  ),
  'apps/api/src/answers/service.ts::createAnswersService>selfIdGet>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/answers/service.ts::createAnswersService>selfIdPut>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/experience/service.ts::createExperienceService>factSource>stagingKey::ImportKeyOpener.open':
    R('principal', 'route passes uid(c); the import row is read under that user’s RLS'),
  // T-863: a visitor without an account. No KMS: the key and the id come from one key store record.
  'apps/api/src/start/session.ts::seal::UserKey.encrypt': R(
    'bound',
    'the key and the guest id are one record, made by issue()',
  ),
  'apps/api/src/start/session.ts::open>text::UserKey.decrypt': R(
    'bound',
    'the key and the guest id come from the record that the cookie names',
  ),
  'apps/api/src/extension/service.ts::createExtensionService>fillSession>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/extension/service.ts::createExtensionService>outcome>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/step-fill/service.ts::createStepFillService>values>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/step-fill/service.ts::createStepFillService>confirmed>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/applications/documents.ts::createDocumentsService>ensure>key::UserKeyring.get': R(
    'principal',
    'ensure(userId) is called from the principal-scoped document routes and the workers’ draft step',
  ),
  'apps/api/src/applications/documents.ts::createDocumentsService>ensure::UserKey.encrypt': R(
    'bound',
    'the key was just fetched for the same userId',
  ),
  'apps/api/src/privacy/service.ts::createPrivacyService>downloadExport>key::KeyProvider.get': R(
    'principal',
    'route passes uid(c)',
  ),
  'apps/api/src/privacy/service.ts::createPrivacyService>downloadExport>archive::UserKey.decrypt':
    R('bound', 'the key was just fetched for the same userId'),
  'apps/api/src/notifications/service.ts::createNotificationsService>subscribePush>sealed::KeyManagementService.encrypt':
    R('principal', 'route passes uid(c); the context user is that id (dynamic test below)'),
  'apps/api/src/notifications/service.ts::createNotificationsService>registerNativePush>sealed::KeyManagementService.encrypt':
    R('principal', 'route passes uid(c); the context user is that id (dynamic test below)'),
  'apps/api/src/auth/provisioning-identities.ts::provisioningIdentities>createUser::UserKeyring.provision':
    R('fresh', 'the id of the user row this call just created (sign-in callback)'),
  'apps/workers/src/notify/push.ts::createPushTargetLoader>open::KeyManagementService.decrypt': R(
    'row',
    'the loader’s user id and the subscription row’s own id (web secrets and native device tokens); the context must match the one sealed with',
  ),
  'apps/workers/src/privacy/export.ts::collectFiles>data::UserKey.decrypt': R(
    'bound',
    'the key was fetched for the export job’s user',
  ),
  'apps/workers/src/privacy/export.ts::runExport>key::UserKeyring.get': R(
    'row',
    'the export job’s user, written by the API from the principal when the export was requested',
  ),
  'apps/workers/src/privacy/export.ts::runExport>sealed::UserKey.encrypt': R(
    'bound',
    'the key was just fetched for the same userId',
  ),
  'apps/workers/src/resume/workflow.ts::registerResumeImport>parseMerge>key::?.open': R(
    'row',
    'the workflow input, written by the API from the principal; the import row is read under that user’s RLS',
  ),
  'apps/workers/src/runtime/boot-general.ts::buildResumeImport>importKeys>create::ImportKeyService.create':
    R('row', 'forwards the workflow’s user id unchanged'),
  'apps/workers/src/runtime/boot-general.ts::buildResumeImport>importKeys>open::ImportKeyService.open':
    R('row', 'forwards the workflow’s user id unchanged'),
  'apps/workers/src/runtime/boot-general.ts::buildResumeImport>importKeys>create::ImportKeyService.create#2':
    R('row', 'forwards the workflow’s user id unchanged'),
  'apps/workers/src/runtime/boot-general.ts::buildResumeImport>importKeys>open::ImportKeyService.open#2':
    R('row', 'forwards the workflow’s user id unchanged'),
  'apps/workers/src/privacy/external/hooks.ts::googleGrantDeletionHook>run>token::CredentialOpener.decrypt':
    R('row', 'the deletion request’s user, with a ref built from the connection row'),
  'packages/inbox/src/gmail/connect.ts::createGmailConnectService>finish>enc::CredentialSealer.encrypt':
    R('principal', 'the connect callback’s state carries the user the sign-in started for'),
  'packages/inbox/src/gmail/worker.ts::createGmailWorker>accessToken>refresh::CredentialOpener.decrypt':
    R('row', 'the connection row’s own user id (refreshTokenRef(c.userId, c.id))'),
  'packages/inbox/src/gmail/worker.ts::createGmailWorker>disconnect>refresh::CredentialOpener.decrypt':
    R('row', 'the connection row’s own user id'),
  'apps/api/src/routing/subject.ts::subjectBoundKms>generateDataKey::KeyManagementService.generateDataKey':
    R('guard', 'forwards the context after checking its user_id is the request subject'),
  'apps/api/src/routing/subject.ts::subjectBoundKms>encrypt::KeyManagementService.encrypt': R(
    'guard',
    'forwards the context after checking its user_id is the request subject',
  ),
  'apps/api/src/routing/subject.ts::subjectBoundKms>decrypt::KeyManagementService.decrypt': R(
    'guard',
    'forwards the context after checking its user_id is the request subject',
  ),
  'apps/api/src/routing/subject.ts::get::UserKeyring.get': R(
    'guard',
    'forwards userId after checking it is the request subject',
  ),
  'apps/api/src/routing/subject.ts::provision::UserKeyring.provision': R(
    'guard',
    'forwards userId after checking it is the request subject',
  ),
  'apps/api/src/routing/subject.ts::rewrap::UserKeyring.rewrap': R(
    'guard',
    'forwards userId after checking it is the request subject',
  ),
  'packages/sending/src/in-app-send.ts::sendInApp>userKey::UserKeyring.get': R(
    'row',
    'the user of the delivery job, written by the database when the application was queued; the application is read under that user’s RLS just before',
  ),
  'packages/db/src/codecs/encrypted.ts::encryptField::UserKey.encrypt': R(
    'bound',
    'the field ref’s user must equal the key’s user (UserKey refuses another user’s ref)',
  ),
};

/** Argument forms that are the authenticated subject. */
const PRINCIPAL = [
  /^uid\(c\)$/,
  /^uid\(ctx\)$/,
  /^need\(c\.principal, 'principal'\)\.userId$/,
  /^c\.principal\.userId$/,
  /^principal\.userId$/,
  /^ctx\.principal\.userId$/,
  /^webActor\(ctx\.principal\)\.userId$/,
  /^userId$/,
];
const UNTRUSTED = /\b(body|params|query|headers|input|req\b|request)\b/;

let cached: ReturnType<typeof scan> | undefined;
const census = (): Site[] => (cached ??= scan()).sites;

describe('CO-19: KMS encryption contexts carry the authenticated subject (TM-KEY-02)', () => {
  it('every call that reaches KMS or returns a user key is registered', () => {
    const found = census().map((s) => s.key);
    expect(found.filter((k) => !(k in REGISTRY))).toEqual([]);
    expect(Object.keys(REGISTRY).filter((k) => !found.includes(k))).toEqual([]);
  }, 600_000); // slower under the coverage run (T-808)

  it('a user id passed to a KMS-reaching function is the principal, never the request body', () => {
    const bad: string[] = [];
    for (const s of census()) {
      const entry = REGISTRY[s.key];
      if (entry?.source !== 'principal' || !s.key.startsWith('apps/api/')) continue;
      if (s.origin.kind !== 'param') {
        bad.push(`${s.key}: not a parameter`);
        continue;
      }
      if (s.callers.length === 0) bad.push(`${s.key}: no callers found`);
      for (const c of s.callers)
        if (UNTRUSTED.test(c.arg) || !PRINCIPAL.some((re) => re.test(c.arg)))
          bad.push(`${s.key}: ${c.where} passes \`${c.arg}\``);
    }
    expect(bad).toEqual([]);
  }, 600_000); // slower under the coverage run (T-808)

  it('a user id read from a token is used only after the attempt row confirmed it', () => {
    for (const s of census().filter((x) => REGISTRY[x.key]?.source === 'verified')) {
      expect(s.origin.kind).not.toBe('param');
      // The name must be a result of the verifying call (`verified`, `gate`, or the claimed row),
      // not the parsed token.
      const text =
        s.origin.kind === 'prop' ? s.origin.object : s.origin.kind === 'other' ? s.origin.text : '';
      expect(text, s.key).not.toMatch(/^token\b/);
    }
  }, 600_000); // slower under the coverage run (T-808)
});

describe('CO-19: recording KMS sees the subject in every context', () => {
  const USER = randomUUID();
  const OTHER = randomUUID();

  it('UserKeyring: provision, get and rewrap bind the user they were called for', async () => {
    const kms = new LocalKms();
    const wrapping = kms.createKey();
    const stored = new Map<string, StoredKey>();
    const keyring = new UserKeyring({
      kms,
      wrappingKeyId: wrapping,
      ttlMs: 0,
      store: {
        load: (u) => Promise.resolve(stored.get(u) ?? null),
        saveIfAbsent: (u, k) => Promise.resolve(stored.get(u) ?? (stored.set(u, k), k)),
        replace: (u, k) => Promise.resolve(void stored.set(u, k)),
        destroy: (u) => Promise.resolve(void stored.delete(u)),
      },
    });
    await keyring.provision(USER);
    await keyring.get(USER);
    await keyring.rewrap(USER, kms.createKey());
    expect(kms.calls.length).toBeGreaterThanOrEqual(3);
    for (const c of kms.calls) expect(c.context).toMatchObject(dekContext(USER));
    expect(kms.calls.some((c) => c.context['user_id'] === OTHER)).toBe(false);
  });

  it('ImportKeyService: create and open bind the user argument', async () => {
    const kms = new LocalKms();
    const svc = new ImportKeyService(kms, kms.createKey());
    const importId = randomUUID();
    const { wrapped } = await svc.create(USER, importId);
    await svc.open(USER, importId, wrapped);
    expect(kms.calls.map((c) => c.context['user_id'])).toEqual([USER, USER]);
  });

  it('CredentialCipher: seal and open bind the user of the field reference', async () => {
    const kms = new LocalKms();
    const cipher = new CredentialCipher(kms, kms.createKey());
    const ref = {
      userId: USER,
      table: 'gmail_connections',
      column: 'enc_refresh_token',
      rowId: randomUUID(),
    };
    const ct = await cipher.encrypt(ref, 'refresh');
    await cipher.decrypt(ref, ct);
    expect(kms.calls.map((c) => c.context['user_id'])).toEqual([USER, USER]);
  });

  it('subscribePush: the sealed auth secret is bound to the subscribing user', async () => {
    const kms = new LocalKms();
    const svc = createNotificationsService({
      db: { withUserTx: () => Promise.reject(new Error('stop after KMS')) },
      kms,
      notifyKeyId: kms.createKey(),
      vapidPublicKey: 'k',
    } as never);
    await svc
      .subscribePush(USER, {
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: { p256dh: 'p', auth: Buffer.from('secret').toString('base64url') },
      })
      .catch(() => undefined);
    expect(kms.calls.map((c) => c.context['user_id'])).toEqual([USER]);
  });

  it('registerNativePush: the sealed device token is bound to the registering user (T-934)', async () => {
    const kms = new LocalKms();
    const svc = createNotificationsService({
      db: { withUserTx: () => Promise.reject(new Error('stop after KMS')) },
      kms,
      notifyKeyId: kms.createKey(),
      notifyHmacKeys: [{ version: 1, key: new Uint8Array(32).fill(1) }],
    } as never);
    await svc
      .registerNativePush(USER, '018f0000-0000-7000-8000-000000000009', {
        provider: 'fcm',
        token: `fcm:${'Z'.repeat(120)}`,
      })
      .catch(() => undefined);
    expect(kms.calls.map((c) => c.context['user_id'])).toEqual([USER]);
    expect(kms.calls.map((c) => c.context['purpose'])).toEqual(['push']);
  });
});
