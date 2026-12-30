import { assertionBootProblem } from './lib/client-assertion-keys.js';

/** Boot checks for the employer web process (T-965 part 5): refuse to start rather than run unsafe. */
export function register(): void {
  const assertion = assertionBootProblem(process.env);
  if (assertion !== null) throw new Error(assertion);
}
