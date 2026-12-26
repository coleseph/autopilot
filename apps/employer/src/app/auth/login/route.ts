/** Starts employer sign-in: asks the employer API for the authorization URL and goes there. */
import { employerApiOrigin } from '../../../lib/api.js';
import { startSignIn } from '../../../lib/auth-flow.js';

export async function GET(request: Request): Promise<Response> {
  return startSignIn(request, { apiOrigin: employerApiOrigin() });
}
