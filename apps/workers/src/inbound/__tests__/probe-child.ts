/** What a taken-over parser could do: each attempt is reported by the class of its refusal. */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { installNoNetwork } from '../../resume/sandbox/no-network.js';

installNoNetwork();
const tried = async (what: () => unknown): Promise<string> => {
  try {
    await what();
    return 'done';
  } catch (e) {
    const { code, message } = e as { code?: string; message: string };
    return code ?? message;
  }
};
process.stdin.resume();
process.stdin.on('end', () => {
  void (async () => {
    const seen = [
      await tried(() => readFileSync('/etc/passwd')),
      await tried(() => {
        writeFileSync('/tmp/t1014-probe', 'x');
      }),
      await tried(() => spawnSync('/bin/true')),
      await tried(() => fetch('http://169.254.170.2/')),
      // No credential to take, whatever the parent holds.
      Object.keys(process.env).join(),
    ];
    process.stdout.write(
      JSON.stringify({
        from: null,
        subject: '',
        messageId: null,
        text: seen.join('|'),
        calendar: null,
        receivedFor: null,
        cut: false,
      }),
    );
  })();
});
