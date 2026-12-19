/**
 * Lambda entry of the resume extractor (docs/design/T-203.md section 4.1). Same handler as the
 * local child; network denial is installed before the extractor libraries load, as a second
 * layer under the function's no-egress security group. Event: `{ kind, bytes }` with the file as
 * base64. Result: the ExtractResult JSON. No other input is read; nothing is logged but codes.
 */
import { installNoNetwork } from './no-network.js';
import { FileKind } from './result.js';

installNoNetwork();

export async function handler(event: unknown): Promise<unknown> {
  const e = (event ?? {}) as { kind?: unknown; bytes?: unknown };
  const kind = FileKind.safeParse(e.kind);
  if (!kind.success || typeof e.bytes !== 'string') return { ok: false, error: 'unsupported_file' };
  const { extract } = await import('./handler.js');
  return extract(Buffer.from(e.bytes, 'base64'), kind.data);
}
