/**
 * The cookie that ties a phone's Gmail consent to the browser session the app opened (T-926 D1).
 * The value is random and only its hash is stored by the API; it lives for one flow and is cleared
 * the moment the callback has handed Google's answer over.
 */
export const GMAIL_FLOW_COOKIE = '__Host-ap_gmail_flow';
export const GMAIL_FLOW_MAX_AGE_S = 600;

const SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function isFlowCookieValue(v: string | undefined): v is string {
  return v !== undefined && SHAPE.test(v);
}

/** Phone states carry an `m.` prefix; web states never do. The API decides from its own record. */
export function isPhoneState(state: string | null): state is string {
  return state !== null && /^m\.[A-Za-z0-9_-]{32}$/.test(state);
}
