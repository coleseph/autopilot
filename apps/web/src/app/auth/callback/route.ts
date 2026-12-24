/** WorkOS redirects here after sign-in. The API completes it; its cookies are set on this origin. */
import { apiOrigin } from '../../../lib/api-origin.js';
import { completeSignIn } from '../../../lib/auth-flow.js';

export async function GET(request: Request): Promise<Response> {
  return completeSignIn(request, {
    apiOrigin: apiOrigin(),
    mobileRedirectUris: process.env.MOBILE_REDIRECT_URIS,
  });
}
