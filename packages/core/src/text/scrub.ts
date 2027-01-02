/**
 * The last line of defence for any string that leaves a process in a log or report (T-105
 * section 2). It masks common sensitive shapes; UUIDs and ISO timestamps survive. Pure, so the
 * server logger (`@autopilot/observability`) and the phone's logger (T-911 R12) share one table.
 */
export const MAX_STRING = 2048;

const PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['jwt', /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g],
  ['bearer', /\bBearer\s+[\w.~+/=-]{8,}/gi],
  ['aws-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['api-key', /\bsk-[a-z]{2,}-[\w-]{8,}/gi],
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['ssn', /\b\d{3}-\d{2}-\d{4}\b/g],
  ['dob', /\b(?:dob|birth\w*)\W{0,3}(?:19|20)\d\d[-/]\d\d[-/]\d\d\b/gi],
  ['phone', /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g],
  ['secret', /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g],
];

/**
 * Drizzle puts every bound value of a failed query in the error's own message, after `params:`.
 * Those are row values of any class and have no shape to match, so all of them go. The statement
 * before them holds placeholders only and stays, for whoever reads the log.
 */
const QUERY_PARAMS = /(Failed query:[\s\S]*?params:)[\s\S]*/;

/** Masks common sensitive shapes in any emitted string and truncates it to MAX_STRING. */
export function scrubString(input: string): string {
  let out = input.length > MAX_STRING ? `${input.slice(0, MAX_STRING)}[truncated]` : input;
  out = out.replace(QUERY_PARAMS, '$1 [SCRUBBED:params]');
  for (const [kind, re] of PATTERNS) out = out.replace(re, `[SCRUBBED:${kind}]`);
  return out;
}
