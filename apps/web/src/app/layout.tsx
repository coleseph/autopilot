import '@autopilot/ui/styles.css';
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: { default: 'Autopilot', template: '%s · Autopilot' },
  description: 'Apply to jobs and keep your job-search email in order.',
  robots: { index: false, follow: false },
};

/** The ap_theme cookie (system|light|dark) is read on the server, so there is no flash and no inline script. */
export function themeFrom(value: string | undefined): 'light' | 'dark' | undefined {
  return value === 'light' || value === 'dark' ? value : undefined;
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading request headers makes every page dynamic, which the per-request CSP nonce needs.
  await headers();
  const theme = themeFrom((await cookies()).get('ap_theme')?.value);
  return (
    <html lang="en" {...(theme ? { 'data-theme': theme } : {})}>
      <body>{children}</body>
    </html>
  );
}
