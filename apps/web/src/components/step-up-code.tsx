/**
 * The code box of a form that asks for a step-up first: hidden until the API has handed back a
 * challenge, then the challenge rides along with the six-digit code. It decides nothing; the API does.
 */
export function StepUpCode({ challenge }: { readonly challenge: string | undefined }) {
  if (challenge === undefined) return null;
  return (
    <>
      <input type="hidden" name="challenge" value={challenge} />
      <label>
        Code from your authenticator app{' '}
        <input
          name="code"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          autoComplete="one-time-code"
        />
      </label>
    </>
  );
}
