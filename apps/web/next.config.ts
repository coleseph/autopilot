import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// The container image (T-702) builds with NEXT_OUTPUT=standalone: a self-contained server traced from
// the repository root, so workspace packages are included. Other builds are unchanged.
const standalone = process.env.NEXT_OUTPUT === 'standalone';

const config: NextConfig = {
  reactStrictMode: true,
  ...(standalone
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
      }
    : {}),
  // Test builds only (AUTOPILOT_E2E_BUILD=1) include the fixture data sources; inlining the value
  // lets the bundler drop them from every other build (T-727, checked by e2e/bundle.test.ts).
  env: { AUTOPILOT_E2E_BUILD: process.env.AUTOPILOT_E2E_BUILD === '1' ? '1' : '' },
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // The service worker is served from the app origin with the widest scope it may claim ('/'), and is
  // never cached for long, so a fixed worker reaches people at their next visit (T-731).
  headers() {
    return Promise.resolve([
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache' },
          { key: 'Content-Type', value: 'text/javascript; charset=utf-8' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ]);
  },
  // No `X-Powered-By`; the security headers and the nonce CSP are set in src/proxy.ts.
  poweredByHeader: false,
  // Next 16.5 writes AGENTS.md into the app on `next dev`; keep the tree clean (T-701 dev:stack).
  agentRules: false,
  // Resume imports post a file (4 MB at most) to a server action; the default limit is 1 MB.
  experimental: { agentUpgrade: false, serverActions: { bodySizeLimit: '5mb' } },
  // No next/image: avoids the optional sharp/libvips (LGPL) dependency, which the licence gate refuses.
  images: { unoptimized: true },
  // Workspace packages export TypeScript sources.
  transpilePackages: ['@autopilot/ui', '@autopilot/observability', '@autopilot/contracts'],
  // The repo imports TypeScript with `.js` specifiers (NodeNext style); map them back to sources.
  webpack(config: { resolve: { extensionAlias?: Record<string, string[]> } }) {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
};

export default config;
