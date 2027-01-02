import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

// Each test runs dependency-cruiser, which passes the 5 s default on a busy runner.
vi.setConfig({ testTimeout: 60_000 });

function cruise(fixture: string) {
  const r = spawnSync(
    'pnpm',
    [
      'exec',
      'depcruise',
      `tools/boundaries/fixtures/${fixture}`,
      '--config',
      '.dependency-cruiser.cjs',
      '--no-cache',
    ],
    { encoding: 'utf8' },
  );
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('dependency-cruiser boundary rules', () => {
  it('passes a compliant tree', () => {
    expect(cruise('good').status).toBe(0);
  });

  it('fails when a package imports an app', () => {
    const r = cruise('bad');
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('no-package-imports-apps');
  });

  it('fails when core imports another package or llm-gateway internals', () => {
    const r = cruise('bad');
    expect(r.out).toContain('core-depends-only-on-contracts');
    expect(r.out).toContain('no-llm-gateway-internals');
  });

  it('fails when packages/kv imports anything but contracts (T-714)', () => {
    expect(cruise('bad').out).toContain('kv-depends-only-on-contracts');
  });

  it('fails when packages/documents imports anything but contracts and core (T-704)', () => {
    expect(cruise('bad').out).toContain('documents-depends-only-on-contracts-and-core');
  });

  it('fails when packages/app-client imports anything but contracts and core (T-904)', () => {
    expect(cruise('bad').out).toContain('app-client-depends-only-on-contracts-and-core');
  });

  it('fails when anything but web or mobile imports packages/app-client (T-904)', () => {
    const r = cruise('bad');
    expect(r.out).toContain('only-clients-import-app-client');
    expect(r.out).toContain('apps/api/src/uses-client.ts');
  });

  it('fails when a unit imports a package its layout entry does not list (T-819)', () => {
    const r = cruise('bad');
    expect(r.out).toContain('allowed-imports-packages-billing');
    expect(r.out).toContain('packages/billing/src/b.ts');
  });

  it('fails when production code imports the scripted model answers (T-728)', () => {
    expect(cruise('bad').out).toContain('no-production-imports-fixtures');
    expect(cruise('bad').out).toContain('soak-imports-only-fixtures-ats');
  });

  it('fails when the resume sandbox imports a workspace package (T-203)', () => {
    expect(cruise('bad').out).toContain('resume-sandbox-isolated');
  });

  it('fails when apps/admin imports anything from packages/db except the support module', () => {
    const r = cruise('bad');
    expect(r.out).toContain('admin-imports-only-support-db');
  });

  it('T-910: only the one session test in apps/api may import apps/mobile', () => {
    // The good tree has apps/api/test/auth/mobile-session.test.ts importing apps/mobile and passes.
    const r = cruise('bad');
    expect(r.out).toContain('no-apps-cross-import');
    expect(r.out).toContain('apps/api/test/auth/mobile-session.helper.ts');
    expect(r.out).toContain('apps/api/src/uses-mobile.ts');
    expect(r.out).not.toContain('apps/api/test/auth/mobile-session.test.ts');
  });

  it('fails when apps/mobile imports a workspace package other than contracts, core and app-client (T-903)', () => {
    expect(cruise('bad').out).toContain('mobile-imports-only-contracts-core-app-client');
  });

  it('fails when the copy-sheet service reaches the model gateway, even through another module (T-732)', () => {
    expect(cruise('bad').out).toContain('copy-sheet-never-reaches-a-model');
  });

  it('fails when the gmail role composition reaches crawler or sources code, even through another module (CO-18)', () => {
    expect(cruise('bad').out).toContain('gmail-role-imports-no-hostile-web-parsers');
  });

  it('fails when the mail service reaches crawler code, even through another module (T-1014)', () => {
    expect(cruise('bad').out).toContain('mail-service-imports-no-other-work');
  });

  it('fails when production code imports the consent test doubles, and lets tests do it (T-924)', () => {
    expect(cruise('bad').out).toContain('ai-consent-test-double-only-in-tests');
    expect(cruise('good').status).toBe(0);
  });

  it('fails when a route outside the start page looks a visitor up (T-869 D3)', () => {
    expect(cruise('bad').out).toContain('visitor-sessions-stay-in-start');
    expect(cruise('good').status).toBe(0);
  });

  it('fails when the extension reaches the submit step of the runner or server packages (T-408)', () => {
    expect(cruise('bad').out).toContain('extension-never-reaches-the-submit-step');
  });

  it('T-957 AC 6: fails when another file loads the clicker or the step that asks for the press', () => {
    const { out } = cruise('bad');
    expect(out).toContain('extension-submits-only-from-send-click');
    expect(out).toContain('extension-asks-for-a-press-only-after-go');
    // The content script entry and the send worker may, and the good tree has both.
    expect(cruise('good').status).toBe(0);
  });

  it('fails when the step filler reaches code that can press Next or Submit (T-754 AC 1)', () => {
    const r = cruise('bad');
    expect(r.out).toContain('step-fill-never-navigates');
    expect(r.out).toContain('packages/ats-core/src/step/reaches-submit.ts');
    expect(r.out).toContain('packages/ats-core/src/step/reaches-through.ts');
    expect(cruise('good').status).toBe(0);
  });

  it('fails when the employer app imports candidate contracts or client code (T-965 D11)', () => {
    const r = cruise('bad');
    expect(r.out).toContain('employer-app-imports-only-employer-contracts');
    expect(r.out).toContain('apps/employer/src/e.ts');
    expect(r.out).toContain('allowed-imports-apps-employer');
  });

  it('fails when an employer API handler imports a candidate service, and allows the shared plumbing (T-965 D11)', () => {
    const r = cruise('bad');
    expect(r.out).toContain('employer-api-imports-only-employer-surfaces');
    expect(r.out).toContain('apps/api/src/applications/service.ts');
    expect(r.out).not.toContain(
      'handler.ts → tools/boundaries/fixtures/bad/apps/api/src/auth/cookies.ts',
    );
    expect(cruise('good').status).toBe(0);
  });
});
