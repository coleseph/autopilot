/**
 * T-991: the API's sign-up setting comes from the committed launch gate of the commit being
 * deployed (docs/design/T-510.md section 8). Anything but a readable `go: true` keeps sign-up by
 * invitation.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const GATE = fileURLToPath(new URL('../../docs/security/launch-gate.json', import.meta.url));

export function publicSignup(path: string = GATE): 'true' | 'false' {
  try {
    const gate: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof gate === 'object' && gate !== null && 'go' in gate && gate.go === true
      ? 'true'
      : 'false';
  } catch {
    return 'false';
  }
}
