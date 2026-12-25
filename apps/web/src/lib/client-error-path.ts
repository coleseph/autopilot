/**
 * The parts of the client error beacon (T-817) that the browser bundle needs. Kept apart from
 * `client-error.ts`, which parses with zod: a browser import of that file puts zod in every page's
 * first-load JavaScript (T-813 budget).
 */
export const CLIENT_ERROR_PATH = '/beacon/error';

/**
 * The phone pages (/m/*) carry pairing codes, step-up tickets and state in the URL fragment (T-902),
 * so nothing is reported from them, and the server drops a report that names one.
 */
export function isReportableRoute(pathname: string): boolean {
  return !/^\/m(?:[/?#]|$)/.test(pathname);
}
