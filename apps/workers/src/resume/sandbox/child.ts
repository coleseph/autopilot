/**
 * Entry point of the local sandbox child (docs/design/T-203.md section 4.2). Network denial is
 * installed before the extractor libraries are loaded. Input on stdin: one byte for the kind
 * (0 = pdf, 1 = docx) followed by the file. Output on stdout: the ExtractResult JSON.
 */
import { installNoNetwork } from './no-network.js';

installNoNetwork();

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const input = Buffer.concat(chunks);
  const kind = input[0] === 1 ? 'docx' : 'pdf';
  const { extract } = await import('./handler.js');
  const result = await extract(input.subarray(1), kind);
  process.stdout.write(JSON.stringify(result));
}

// A failure ends the child non-zero; the parent treats that as a failed extraction (T-710).
main().catch(() => {
  process.exit(1);
});
