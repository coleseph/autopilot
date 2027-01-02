/**
 * Entry point of the child that reads one received message (T-1014 part 3, T-1013 section 3.3). The
 * network is taken away before the parser is loaded. In on stdin: the message as it was received.
 * Out on stdout: what `readRawMail` made of it, as JSON.
 */
import { installNoNetwork } from '../resume/sandbox/no-network.js';

installNoNetwork();

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const { readRawMail } = await import('@autopilot/inbox/raw-mail');
  process.stdout.write(JSON.stringify(readRawMail(Buffer.concat(chunks))));
}

// No text of the error: it could quote the message. The parent sees the exit code only.
main().catch(() => {
  process.exit(1);
});
