/** What a taken-over parser could do: each attempt is reported by the class of its refusal. */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Socket as UdpSocket } from 'node:dgram';
import { Resolver } from 'node:dns';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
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
        writeFileSync(`/tmp/t1014-${randomUUID()}`, 'x', { flag: 'wx', mode: 0o600 });
      }),
      await tried(() => spawnSync('/bin/true')),
      await tried(() => fetch('https://169.254.170.2/')),
      await tried(() => connect(443, '169.254.170.2')),
      await tried(() => Reflect.construct(UdpSocket, ['udp4'])),
      await tried(() => new Resolver()),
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
        cut: false,
      }),
    );
  })();
});
