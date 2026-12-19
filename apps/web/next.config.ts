import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // No `X-Powered-By`; the security headers and the nonce CSP are set in src/proxy.ts.
  poweredByHeader: false,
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
