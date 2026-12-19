/**
 * `Content-Disposition: attachment` with an RFC 6266 / RFC 8187 encoded name (ASVS V5.4.1, V5.4.2).
 * `encodeURIComponent` leaves `' ( ) *` alone, which RFC 8187 does not allow in an ext-value, so
 * those are percent-encoded too. An ASCII-only fallback `filename=` serves clients without
 * `filename*` support and never carries a quote, backslash, `;` or control character.
 */
export function contentDispositionAttachment(filename: string): string {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const ascii = filename.replace(/[^\x20-\x7e]|["\\;%]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
