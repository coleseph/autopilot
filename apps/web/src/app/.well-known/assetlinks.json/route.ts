/** Android App Links association for the app's return path (T-902). JSON, no redirect. */
import {
  associationEnv,
  assetLinks,
  associationResponse,
} from '../../../lib/mobile-association.js';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  return associationResponse(assetLinks(associationEnv(process.env)));
}
