import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// The employer web app (T-965 D1): its own origin, its own `__Host-ape_*` cookies, no candidate
// code. Built like apps/web; the container image (part 5) builds with NEXT_OUTPUT=standalone.
const standalone = process.env.NEXT_OUTPUT === 'standalone';

// Two years, subdomains, no preload. Kept equal to HSTS_VALUE in src/lib/csp.ts by a unit test.
const HSTS_VALUE = 'max-age=63072000; includeSubDomains';

const config: NextConfig = {
  reactStrictMode: true,
  ...(standalone
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
      }
    : {}),
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  headers() {
    return Promise.resolve(
      process.env.NODE_ENV === 'production'
        ? [
            {
              source: '/:path*',
              headers: [{ key: 'Strict-Transport-Security', value: HSTS_VALUE }],
            },
          ]
        : [],
    );
  },
  // No `X-Powered-By`; the security headers and the nonce CSP are set in src/proxy.ts.
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  images: { unoptimized: true },
  transpilePackages: ['@autopilot/ui', '@autopilot/contracts'],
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
