import { Page, PageHeader } from '@autopilot/ui';

export const metadata = { title: 'Sign in' };

const REASON: Readonly<Record<string, string>> = {
  failed: 'Sign-in did not finish. Try again.',
  unavailable: 'Sign-in is unavailable right now. Try again in a moment.',
};

/** Employer sign-in. It never signs anyone in to a candidate account (T-965 D3). */
export default async function SignInPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const reason = (await searchParams)?.reason;
  const notice = typeof reason === 'string' ? REASON[reason] : undefined;
  return (
    <Page>
      <PageHeader
        title="Autopilot for employers"
        description="Sign in with your work account. This is separate from any Autopilot job-seeker account."
      />
      {notice === undefined ? null : <p role="alert">{notice}</p>}
      <p>
        <a href="/auth/login">Sign in</a>
      </p>
    </Page>
  );
}
