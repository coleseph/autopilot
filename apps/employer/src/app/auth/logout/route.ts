/** Ends the employer session through the employer API. POST and same-origin only. */
import { employerApiOrigin } from '../../../lib/api.js';
import { signOut } from '../../../lib/auth-flow.js';

export async function POST(request: Request): Promise<Response> {
  return signOut(request, { apiOrigin: employerApiOrigin() });
}
