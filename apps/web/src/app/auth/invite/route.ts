/** T-991: takes a typed invitation code to the API, then starts sign-in. */
import { apiOrigin } from '../../../lib/api-origin.js';
import { enterInvite } from '../../../lib/auth-flow.js';

export async function POST(request: Request): Promise<Response> {
  return enterInvite(request, { apiOrigin: apiOrigin() });
}
