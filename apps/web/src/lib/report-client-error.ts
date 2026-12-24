'use client';

import { CLIENT_ERROR_PATH } from './client-error.js';

/** Tells the server which screen failed: the error class and the route, never the message or the query. */
export function reportClientError(error: Error): void {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
  const body = JSON.stringify({ errorClass: error.name, route: window.location.pathname });
  navigator.sendBeacon(CLIENT_ERROR_PATH, new Blob([body], { type: 'application/json' }));
}
