/** The employer WorkOS client redirects here; the employer API completes sign-in. */
import { employerApiOrigin } from '../../../lib/api.js';
import { completeSignIn } from '../../../lib/auth-flow.js';

export async function GET(request: Request): Promise<Response> {
  return completeSignIn(request, { apiOrigin: employerApiOrigin() });
}
