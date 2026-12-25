'use client';

import { CLIENT_ERROR_PATH, isReportableRoute } from './client-error-path.js';

/** Tells the server which screen failed: the error class and the route, never the message or the query. */
export function reportClientError(error: Error): void {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
  // Only the pathname: never the fragment or the query, and nothing at all from the phone pages.
  const route = window.location.pathname;
  if (!isReportableRoute(route)) return;
  const body = JSON.stringify({ errorClass: error.name, route });
  navigator.sendBeacon(CLIENT_ERROR_PATH, new Blob([body], { type: 'application/json' }));
}
