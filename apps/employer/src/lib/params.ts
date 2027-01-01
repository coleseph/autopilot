/** Route parameters and the `refused` notice, checked before any call is made. */
import { notFound } from 'next/navigation';
import { refusalText } from './copy.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function idParam(value: string): string {
  if (!ID.test(value)) notFound();
  return value;
}

/** `?refused=<status>` from an action's redirect, as plain text; any other value is ignored. */
export function refusedNotice(
  value: string | string[] | undefined,
  words: (status: number) => string = refusalText,
): string | undefined {
  if (typeof value !== 'string' || !/^[1-5]\d\d$/.test(value)) return undefined;
  return words(Number(value));
}
