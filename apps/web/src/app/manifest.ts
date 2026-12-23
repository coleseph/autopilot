import type { MetadataRoute } from 'next';

/**
 * The web app manifest (T-731). iPhones deliver web push only to a site added to the Home Screen,
 * and that needs a manifest. The colours are the T-719 tokens: `--ap-primary` for the theme and
 * `--ap-bg` for the splash. Served from the app origin at /manifest.webmanifest, which the CSP's
 * `manifest-src 'self'` allows.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Autopilot',
    short_name: 'Autopilot',
    description: 'Apply to jobs and keep your job-search email in order.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#1d4ed8',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
