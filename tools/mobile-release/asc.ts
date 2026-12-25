/**
 * T-939 D10/D11, iOS: the App Store Connect API calls for promotion, with Node built-ins only.
 * The API key's JWT is signed here (ES256) and lives 15 minutes. Promotion attaches the TestFlight
 * build that carries the tag's build number, never uploads, and Apple's phased release does the
 * 7-day rollout; halt and resume pause and resume it.
 */
import { createPrivateKey, sign } from 'node:crypto';
import type { Fetch } from './play.ts';
import type { Step } from './rollout.ts';

export const ASC_API = 'https://api.appstoreconnect.apple.com/v1';

export class AscError extends Error {
  override readonly name = 'AscError';
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** An App Store Connect API token: ES256, audience appstoreconnect-v1, at most 20 minutes. */
export function ascToken(
  keyId: string,
  issuerId: string,
  p8: string,
  nowS = Math.floor(Date.now() / 1000),
): string {
  if (!/^[A-Z0-9]{10}$/u.test(keyId)) throw new AscError('the API key id is malformed');
  if (!/^[0-9a-f-]{36}$/u.test(issuerId)) throw new AscError('the issuer id is malformed');
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({ iss: issuerId, iat: nowS, exp: nowS + 900, aud: 'appstoreconnect-v1' }),
  );
  const key = createPrivateKey(p8);
  const sig = sign('sha256', Buffer.from(`${header}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${body}.${b64url(sig)}`;
}

interface Ctx {
  readonly fetch: Fetch;
  readonly token: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function call(
  ctx: Ctx,
  path: string,
  what: string,
  method = 'GET',
  body?: unknown,
): Promise<unknown> {
  const headers = new Headers({ authorization: `Bearer ${ctx.token}` });
  if (body !== undefined) headers.set('content-type', 'application/json');
  const res = await ctx.fetch(`${ASC_API}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) throw new AscError(`${what}: HTTP ${String(res.status)} ${text.slice(0, 500)}`);
  if (text === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AscError(`${what}: the response is not JSON`);
  }
}

interface Resource {
  readonly id: string;
  readonly attributes: Record<string, unknown>;
}

function resources(v: unknown, what: string): Resource[] {
  const data = isRecord(v) ? v['data'] : undefined;
  const list = Array.isArray(data) ? data : data === undefined || data === null ? [] : [data];
  return list.map((r) => {
    if (!isRecord(r) || typeof r['id'] !== 'string')
      throw new AscError(`${what}: a resource has no id`);
    return { id: r['id'], attributes: isRecord(r['attributes']) ? r['attributes'] : {} };
  });
}

const one = (v: unknown, what: string): Resource => {
  const [r] = resources(v, what);
  if (r === undefined) throw new AscError(`${what}: nothing came back`);
  return r;
};

export interface IosPromoteInput {
  readonly fetch: Fetch;
  readonly token: string;
  readonly appId: string;
  readonly version: string;
  readonly buildNumber: number;
  readonly step: Step;
}

const q = encodeURIComponent;

/**
 * The TestFlight build for this exact version and build number, which must have processed. App Store
 * Connect exposes no hash of the uploaded binary, so on iOS the build number is the tie to the
 * attested, signed upload (D10); Android checks Play's stored SHA-256 instead.
 */
async function findBuild(ctx: Ctx, input: IosPromoteInput): Promise<Resource> {
  const found = resources(
    await call(
      ctx,
      `/builds?filter[app]=${q(input.appId)}&filter[version]=${q(String(input.buildNumber))}` +
        `&filter[preReleaseVersion.version]=${q(input.version)}&limit=2`,
      'find the build',
    ),
    'find the build',
  );
  if (found.length !== 1)
    throw new AscError(
      `expected one build ${input.version} (${String(input.buildNumber)}), found ${String(found.length)}`,
    );
  const build = found[0] as Resource;
  if (build.attributes['processingState'] !== 'VALID')
    throw new AscError(
      `build ${String(input.buildNumber)} is ${String(build.attributes['processingState'])}, not VALID`,
    );
  return build;
}

async function findVersion(ctx: Ctx, input: IosPromoteInput): Promise<Resource | undefined> {
  return resources(
    await call(
      ctx,
      `/apps/${q(input.appId)}/appStoreVersions?filter[versionString]=${q(input.version)}&filter[platform]=IOS&limit=2`,
      'find the App Store version',
    ),
    'find the App Store version',
  )[0];
}

async function phasedRelease(ctx: Ctx, versionId: string): Promise<Resource | undefined> {
  return resources(
    await call(
      ctx,
      `/appStoreVersions/${q(versionId)}/appStoreVersionPhasedRelease`,
      'read the phased release',
    ),
    'read the phased release',
  )[0];
}

/** What the step did, for the job log. */
export async function promoteIos(input: IosPromoteInput): Promise<string> {
  if (!/^\d+$/u.test(input.appId)) throw new AscError('the App Store app id is malformed');
  if (!/^(0|[1-9]\d{0,2})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/u.test(input.version))
    throw new AscError('the version is malformed');
  if (!Number.isInteger(input.buildNumber) || input.buildNumber < 1)
    throw new AscError('the build number is malformed');
  return input.step === 'start' ? startIos(input) : moveIos(input);
}

/** Opens a review submission holding the version and submits it. */
async function submitForReview(ctx: Ctx, appId: string, versionId: string): Promise<void> {
  const submission = one(
    await call(ctx, '/reviewSubmissions', 'open a review submission', 'POST', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    }),
    'open a review submission',
  );
  await call(ctx, '/reviewSubmissionItems', 'add the version to the submission', 'POST', {
    data: {
      type: 'reviewSubmissionItems',
      relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });
  await call(ctx, `/reviewSubmissions/${q(submission.id)}`, 'submit for review', 'PATCH', {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
}

/** D10: attach the TestFlight build to the App Store version and submit it with a phased release. */
async function startIos(input: IosPromoteInput): Promise<string> {
  const ctx: Ctx = input;
  {
    const build = await findBuild(ctx, input);
    let version = await findVersion(ctx, input);
    if (version === undefined)
      version = one(
        await call(ctx, '/appStoreVersions', 'create the App Store version', 'POST', {
          data: {
            type: 'appStoreVersions',
            attributes: {
              platform: 'IOS',
              versionString: input.version,
              releaseType: 'AFTER_APPROVAL',
            },
            relationships: { app: { data: { type: 'apps', id: input.appId } } },
          },
        }),
        'create the App Store version',
      );
    await call(
      ctx,
      `/appStoreVersions/${q(version.id)}/relationships/build`,
      'attach the build',
      'PATCH',
      {
        data: { type: 'builds', id: build.id },
      },
    );
    if ((await phasedRelease(ctx, version.id)) === undefined)
      await call(ctx, '/appStoreVersionPhasedReleases', 'turn on the phased release', 'POST', {
        data: {
          type: 'appStoreVersionPhasedReleases',
          attributes: { phasedReleaseState: 'INACTIVE' },
          relationships: {
            appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
          },
        },
      });
    await submitForReview(ctx, input.appId, version.id);
    return `submitted ${input.version} (${String(input.buildNumber)}) for review with a phased release`;
  }
}

/** D11: pause, resume or finish Apple's phased release, only from the state each step needs. */
async function moveIos(input: IosPromoteInput): Promise<string> {
  const ctx: Ctx = input;
  const want: Partial<Record<Step, [string, string]>> = {
    halt: ['ACTIVE', 'PAUSED'],
    resume: ['PAUSED', 'ACTIVE'],
    complete: ['ACTIVE', 'COMPLETE'],
  };
  const move = want[input.step];
  if (move === undefined)
    throw new AscError(
      `step ${input.step} is Android only: Apple's phased release sets its own pace`,
    );
  const version = await findVersion(ctx, input);
  if (version === undefined)
    throw new AscError(`there is no App Store version ${input.version}; run step start first`);
  const phased = await phasedRelease(ctx, version.id);
  if (phased === undefined) throw new AscError(`version ${input.version} has no phased release`);
  const [from, to] = move;
  if (phased.attributes['phasedReleaseState'] !== from)
    throw new AscError(
      `the phased release is ${String(phased.attributes['phasedReleaseState'])}; step ${input.step} needs ${from}`,
    );
  await call(
    ctx,
    `/appStoreVersionPhasedReleases/${q(phased.id)}`,
    `${input.step} the phased release`,
    'PATCH',
    {
      data: {
        type: 'appStoreVersionPhasedReleases',
        id: phased.id,
        attributes: { phasedReleaseState: to },
      },
    },
  );
  return `phased release of ${input.version} is now ${to}`;
}
