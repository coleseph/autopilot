import { describe, expect, it } from 'vitest';
import { BUILD_TARGETS } from './hosts.js';
import { PERMISSIONS, manifestFor } from './manifest.js';

const prod = manifestFor({
  target: 'prod',
  apiOrigin: 'https://api.autopilot.example',
  filesOrigin: 'https://files.autopilot.example',
  version: '1.2.3',
});
const dev = manifestFor({
  target: 'dev',
  apiOrigin: 'http://127.0.0.1:4000',
  filesOrigin: 'http://127.0.0.1:4566',
  version: '0.0.1',
});
const GH = [
  'https://boards.greenhouse.io/*',
  'https://job-boards.greenhouse.io/*',
  'https://boards.eu.greenhouse.io/*',
  'https://job-boards.eu.greenhouse.io/*',
];

const FRAMES = { all_frames: true, match_origin_as_fallback: false, match_about_blank: false };

describe('extension manifest (T-408 §3)', () => {
  it('prod permissions are exactly these six: alarms and tabGroups came with sending (T-957)', () => {
    const exactly = ['storage', 'sidePanel', 'activeTab', 'identity', 'alarms', 'tabGroups'];
    expect(prod.permissions).toEqual(exactly);
    expect(PERMISSIONS).toHaveLength(6);
  });

  it.each(BUILD_TARGETS)('%s has no dangerous permission', (target) => {
    const m = manifestFor({
      target,
      apiOrigin: 'https://api.autopilot.example',
      filesOrigin: 'https://files.autopilot.example',
      version: '1',
    });
    // `scripting` is pinned on its own below (T-754 D13): only with a step script to inject.
    if (target === 'prod') expect(m.permissions).not.toContain('scripting');
    for (const p of ['tabs', 'webRequest', 'cookies', '<all_urls>', 'debugger', 'management']) {
      expect(m.permissions).not.toContain(p);
      expect(m.host_permissions).not.toContain(p);
    }
    expect(m.host_permissions.some((h) => h.includes('*://*') || h.startsWith('*'))).toBe(false);
  });

  it('host permissions equal the adapter hosts plus the API and files origins', () => {
    expect(prod.host_permissions).toEqual([
      ...GH,
      'https://jobs.ashbyhq.com/*',
      'https://jobs.lever.co/*',
      'https://jobs.eu.lever.co/*',
      'https://api.autopilot.example/*',
      'https://files.autopilot.example/*',
    ]);
  });

  it('no loopback in prod; loopback only in non-prod', () => {
    const all = JSON.stringify(prod);
    expect(all).not.toMatch(/127\.0\.0\.1|localhost|http:\/\//);
    expect(dev.host_permissions).toContain('http://127.0.0.1/*');
    expect(dev.content_scripts[0]?.matches).toContain('http://127.0.0.1/greenhouse/*');
    expect(dev.content_scripts[1]?.matches).toContain('http://127.0.0.1/ashby/*');
    expect(dev.content_scripts[2]?.matches).toContain('http://127.0.0.1/lever/*');
  });

  it('has no externally_connectable, web_accessible_resources or custom CSP', () => {
    for (const m of [prod, dev]) {
      expect(Object.keys(m)).not.toContain('externally_connectable');
      expect(Object.keys(m)).not.toContain('web_accessible_resources');
      expect(Object.keys(m)).not.toContain('content_security_policy');
      expect(Object.keys(m)).not.toContain('key');
    }
  });

  it('has no AB-09 host (LinkedIn, Indeed, Glassdoor) anywhere', () => {
    for (const m of [prod, dev])
      expect(JSON.stringify(m)).not.toMatch(/linkedin|indeed|glassdoor/i);
  });

  it('embedded frames: the embedder gets no host permission and about:blank frames get no script', () => {
    for (const m of [prod, dev]) {
      for (const c of m.content_scripts) {
        expect(c.all_frames).toBe(true);
        expect(c.match_origin_as_fallback).toBe(false);
        expect(c.match_about_blank).toBe(false);
        // Matching is on the frame's own URL: only adapter hosts (and loopback fixtures outside prod).
        for (const pat of c.matches)
          expect(pat).toMatch(/^https:\/\/[a-z.-]+\/\*$|^http:\/\/(127\.0\.0\.1|localhost)\//);
      }
    }
  });

  it('content scripts: one per adapter, every frame on an adapter host, document_idle', () => {
    expect(prod.content_scripts).toEqual([
      { matches: GH, js: ['content/greenhouse.js'], run_at: 'document_idle', ...FRAMES },
      {
        matches: ['https://jobs.ashbyhq.com/*'],
        js: ['content/ashby.js'],
        run_at: 'document_idle',
        ...FRAMES,
      },
      {
        matches: ['https://jobs.lever.co/*', 'https://jobs.eu.lever.co/*'],
        js: ['content/lever.js'],
        run_at: 'document_idle',
        ...FRAMES,
      },
    ]);
  });

  it('is MV3 with a module service worker and the side panel', () => {
    expect(prod.manifest_version).toBe(3);
    expect(prod.background).toEqual({ service_worker: 'background.js', type: 'module' });
    expect(prod.side_panel.default_path).toBe('sidepanel.html');
    expect(prod.name).toBe('Autopilot');
    expect(dev.name).toBe('Autopilot (dev)');
  });

  it.each([
    ['prod', 'http://api.autopilot.example'],
    ['prod', 'https://127.0.0.1'],
    ['prod', 'https://localhost'],
    ['dev', 'http://api.autopilot.example'],
    ['staging', 'https://api.example/v1'],
    ['dev', 'https://www.linkedin.com'],
    ['prod', 'not a url'],
  ] as const)('%s refuses apiOrigin or filesOrigin %s', (target, apiOrigin) => {
    expect(() =>
      manifestFor({ target, apiOrigin, filesOrigin: 'https://files.example', version: '1' }),
    ).toThrow();
    expect(() =>
      manifestFor({
        target,
        apiOrigin: 'https://api.example',
        filesOrigin: apiOrigin,
        version: '1',
      }),
    ).toThrow();
  });

  it('refuses unknown targets and bad versions', () => {
    expect(() =>
      manifestFor({
        target: 'PROD' as 'prod',
        apiOrigin: 'https://a.example',
        filesOrigin: 'https://f.example',
        version: '1',
      }),
    ).toThrow();
    expect(() =>
      manifestFor({
        target: 'prod',
        apiOrigin: 'https://a.example',
        filesOrigin: 'https://f.example',
        version: '1.x',
      }),
    ).toThrow();
  });
});

describe('T-754 D13: the step script permission', () => {
  const test = manifestFor({
    target: 'test',
    apiOrigin: 'http://127.0.0.1:4000',
    filesOrigin: 'http://127.0.0.1:4566',
    version: '0.0.1',
  });

  it('production asks for nothing new while no system has a step spec', () => {
    expect(prod.permissions).not.toContain('scripting');
    expect(prod.optional_host_permissions).toBeUndefined();
  });

  it("a build with the fixture's step script has scripting and no content script for it", () => {
    expect(test.permissions).toEqual([...PERMISSIONS, 'scripting']);
    expect(test.optional_host_permissions).toBeUndefined();
    for (const c of test.content_scripts) expect(c.js.join()).not.toContain('step/');
  });
});
