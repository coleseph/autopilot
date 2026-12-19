/**
 * Policy check for the WorkOS environment (T-103 S1). Pure: the deploy step
 * (tools/auth/check-workos-config.ts, T-006 pipeline) feeds it the settings it can read.
 */
export interface WorkOsEnvironmentSettings {
  readonly passwordEnabled: boolean;
  readonly smsMfaEnabled: boolean;
  readonly mfaRequired: boolean;
  readonly passkeysEnabled: boolean;
  readonly magicAuthEnabled: boolean;
  readonly googleOAuthEnabled: boolean;
  readonly sessionIdleSeconds: number;
  readonly sessionAbsoluteSeconds: number;
}

/** Returns one message per violation; empty means the environment complies. */
export function checkWorkOsSettings(s: WorkOsEnvironmentSettings): string[] {
  const problems: string[] = [];
  if (s.passwordEnabled) problems.push('password sign-in must be disabled (ASVS V6.2)');
  if (s.smsMfaEnabled) problems.push('SMS one-time codes must be disabled (ASVS V6.6.1)');
  if (!s.mfaRequired) problems.push('MFA must be required at environment level');
  if (!s.passkeysEnabled) problems.push('passkeys must be enabled');
  if (!s.magicAuthEnabled) problems.push('Magic Auth must be enabled');
  if (!s.googleOAuthEnabled) problems.push('Google sign-in must be enabled');
  if (s.sessionIdleSeconds > 12 * 3600) problems.push('provider idle timeout exceeds 12 h');
  if (s.sessionAbsoluteSeconds > 30 * 24 * 3600)
    problems.push('provider absolute timeout exceeds 30 days');
  return problems;
}
