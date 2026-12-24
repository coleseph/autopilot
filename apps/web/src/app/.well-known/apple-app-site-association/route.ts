/** iOS universal-link association for the app's return path (T-902). JSON, no redirect, no extension. */
import {
  associationEnv,
  appleAppSiteAssociation,
  associationResponse,
} from '../../../lib/mobile-association.js';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  return associationResponse(appleAppSiteAssociation(associationEnv(process.env)));
}
