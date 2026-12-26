/**
 * T-728 D9, journey step 6: the built extension, unpacked in Chromium, paired with the real API
 * through the T-408 PKCE flow, fills the fixture ATS form for the approved application. The harness,
 * acting as the user, presses Submit; the extension reports what it saw.
 *
 * The extension never presses Submit (T-408 AC 1), the page is the loopback fixture ATS, and the
 * build target is `test`, so nothing here can reach a real employer.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { buildExtension } from '../../../apps/extension/scripts/build.js';
import { jobIdFor } from '../../../fixtures/ats/src/index.js';
import type { Api } from '../session.js';

/** The fixture ATS serves its hosted form and Job Board API for this board token only. */
export const FIXTURE_BOARD = 'fixtureco';
/** The fixture ATS variant the journey applies to. */
export const FIXTURE_VARIANT = 'minimal';

export function fixtureJobId(): string {
  return jobIdFor('greenhouse', FIXTURE_VARIANT);
}

/**
 * Chrome's id for an unpacked extension: the first 32 hex digits of SHA-256 over its absolute path,
 * each mapped 0-f to a-p. The API must know the extension's origin before it boots, so the harness
 * picks the directory first and checks the id the browser reports against this.
 */
export function unpackedExtensionId(dir: string): string {
  const hex = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 32);
  return hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

/** A PKCE pair as the extension's pairing.ts makes one (S256, 43-char base64url verifier). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** FakeProvider.validTotpCode, which the dev sign-in provider's one factor accepts. */
const DEV_TOTP_CODE = '123456';

export interface ExtensionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

/**
 * Pairs the way the extension does after the web approval: the signed-in user creates a pairing
 * code for a challenge (step-up route), and the code plus verifier are exchanged at the public token
 * endpoint. `launchWebAuthFlow` itself cannot run headless, so the harness plays the browser hop.
 */
export async function pairExtension(
  api: Api,
  apiOrigin: string,
  installationId: string,
): Promise<ExtensionTokens> {
  // Pairing is a step-up route: a fresh TOTP challenge (the dev provider's fixed code).
  const { challengeId } = await api.auth.step_up_challenge({});
  await api.auth.step_up_verify({ body: { challengeId, code: DEV_TOTP_CODE } });
  const { verifier, challenge } = pkcePair();
  const { code } = await api.auth.extension_pair({
    body: { codeChallenge: challenge, deviceLabel: 'System test browser' },
  });
  const res = await fetch(`${apiOrigin}/v1/auth/extension/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, codeVerifier: verifier, installationId }),
  });
  if (res.status !== 200) throw new Error(`extension token exchange: ${String(res.status)}`);
  return (await res.json()) as ExtensionTokens;
}

export interface ExtensionBrowser {
  readonly ctx: BrowserContext;
  readonly sw: Worker;
  readonly id: string;
  close(): Promise<void>;
}

/** Builds the `test` extension into `extDir` and loads it unpacked in a fresh Chromium profile. */
export async function launchExtension(
  extDir: string,
  origins: { readonly api: string; readonly app: string; readonly files: string },
): Promise<ExtensionBrowser> {
  await buildExtension({
    target: 'test',
    apiOrigin: origins.api,
    appOrigin: origins.app,
    filesOrigin: origins.files,
    version: '0.1.0',
    outDir: extDir,
  });
  const profileDir = mkdtempSync(join(tmpdir(), 'system-ext-profile-'));
  const ctx = await chromium.launchPersistentContext(profileDir, {
    // The new headless mode (the `chromium` channel) is the one that loads extensions.
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  return {
    ctx,
    sw,
    id,
    close: async () => {
      await ctx.close();
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

type ChromeStorage = {
  chrome: {
    storage: {
      session: { set(v: object): Promise<void> };
      local: { set(v: object): Promise<void> };
    };
  };
};

/** Stores the pair where the extension's tokens.ts keeps it (storage.session) and turns fill on. */
export async function signInExtension(sw: Worker, tokens: ExtensionTokens): Promise<void> {
  await sw.evaluate(
    async (t: { accessToken: string; refreshToken: string; expiresIn: number }) => {
      const c = (globalThis as unknown as ChromeStorage).chrome;
      await c.storage.session.set({
        'auth.tokens': {
          accessToken: t.accessToken,
          refreshToken: t.refreshToken,
          expiresAt: Date.now() + t.expiresIn * 1000,
        },
      });
      await c.storage.local.set({ prefs: { autoFillOnOpen: true } });
    },
    {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    },
  );
}

/**
 * The extension's fill overlay (apps/extension/src/content/overlay.ts OVERLAY_HOST_ID). It is drawn
 * once the whole plan has run, after the resume is attached.
 */
const FILL_DONE_MARKER = 'autopilot-fill-overlay';

/**
 * Opens the fixture form and waits until the extension has finished filling it. The email is filled
 * first and the resume last: a click between the two meets a form whose required resume is still
 * empty, the browser blocks the submit, and nothing is ever sent (T-814, journey step 6 flake).
 */
export async function openAndWaitForFill(
  ctx: BrowserContext,
  url: string,
  timeoutMs = 60_000,
): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(
    (marker) =>
      (document.querySelector<HTMLInputElement>('input[name="email"]')?.value ?? '') !== '' &&
      document.getElementById(marker) !== null,
    FILL_DONE_MARKER,
    { timeout: timeoutMs },
  );
  return page;
}

/** The user's own click on the form's Submit button. */
export async function pressSubmit(page: Page): Promise<void> {
  await page.locator('form button[type="submit"], form input[type="submit"]').first().click();
}
