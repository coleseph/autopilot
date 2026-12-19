import { createHash } from 'node:crypto';
import type { UploadedFile } from './model.js';

export interface ParsedBody {
  fields: Record<string, string | string[]>;
  files: Record<string, UploadedFile>;
}

export const MAX_BODY_BYTES = 8 * 1024 * 1024;

function addField(fields: ParsedBody['fields'], name: string, value: string): void {
  const prev = fields[name];
  if (prev === undefined) fields[name] = value;
  else fields[name] = Array.isArray(prev) ? [...prev, value] : [prev, value];
}

export function parseUrlEncoded(body: string): ParsedBody {
  const fields: ParsedBody['fields'] = {};
  for (const [k, v] of new URLSearchParams(body)) addField(fields, k, v);
  return { fields, files: {} };
}

/** Minimal bounded multipart/form-data parser. File bytes are hashed, never stored. */
export function parseMultipart(body: Buffer, contentType: string): ParsedBody {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary) throw new Error('missing multipart boundary');
  const delimiter = Buffer.from(`--${boundary}`);
  const result: ParsedBody = { fields: {}, files: {} };
  let pos = body.indexOf(delimiter);
  while (pos !== -1) {
    const start = pos + delimiter.length;
    if (body.subarray(start, start + 2).toString() === '--') break;
    const next = body.indexOf(delimiter, start);
    if (next === -1) break;
    const part = body.subarray(start + 2, next - 2); // strip leading CRLF and trailing CRLF
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const content = part.subarray(headerEnd + 4);
      const name = /name="([^"]*)"/i.exec(headers)?.[1];
      const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
      if (name !== undefined) {
        if (filename !== undefined) {
          if (filename !== '' || content.length > 0) {
            result.files[name] = {
              filename,
              contentType:
                /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ??
                'application/octet-stream',
              size: content.length,
              sha256: createHash('sha256').update(content).digest('hex'),
            };
          }
        } else {
          addField(result.fields, name, content.toString('utf8'));
        }
      }
    }
    pos = next;
  }
  return result;
}

export function parseBody(body: Buffer, contentType: string): ParsedBody {
  if (contentType.startsWith('multipart/form-data')) return parseMultipart(body, contentType);
  if (contentType.startsWith('application/json')) {
    const raw: unknown = JSON.parse(body.toString('utf8'));
    const fields: ParsedBody['fields'] = {};
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') fields[k] = v;
        else if (Array.isArray(v)) fields[k] = v.map(String);
        else if (v !== null && v !== undefined) fields[k] = String(v);
      }
    }
    return { fields, files: {} };
  }
  return parseUrlEncoded(body.toString('utf8'));
}
