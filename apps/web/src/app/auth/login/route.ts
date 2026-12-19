/** Starts sign-in: asks the API for the WorkOS authorization URL (keeping its state cookie) and sends the browser there. */
import { apiOrigin } from '../../../lib/api-origin.js';
import { startSignIn } from '../../../lib/auth-flow.js';

export async function GET(request: Request): Promise<Response> {
  return startSignIn(request, { apiOrigin: apiOrigin() });
}
