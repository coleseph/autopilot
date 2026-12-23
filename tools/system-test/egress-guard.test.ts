/**
 * The egress backstop (T-728 review condition 2), run in a child process with the guard preloaded,
 * so it sees exactly what a stack process would.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const GUARD = fileURLToPath(new URL('./egress-guard.mjs', import.meta.url));

function run(script: string, env: Record<string, string> = {}): string {
  const r = spawnSync(process.execPath, ['--import', GUARD, '--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ENV: 'test', ...env },
    timeout: 20_000,
  });
  return `${r.stdout}${r.stderr}`;
}

const SERVER = `
import { createServer } from 'node:http';
const srv = createServer((_q, r) => r.end('ok')).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const port = srv.address().port;
`;

describe('egress guard', () => {
  it('lets loopback through by address and by name', () => {
    const out = run(`${SERVER}
      console.log(await (await fetch('http://127.0.0.1:' + port)).text());
      console.log(await (await fetch('http://localhost:' + port)).text());
      const net = await import('node:net');
      await new Promise((r) => net.connect(port, 'localhost').on('connect', function () { this.end(); r(); }));
      srv.close();`);
    expect(out).toContain('ok\nok');
    expect(out).toContain('[egress-guard] refusals=0');
  });

  it('refuses a public address through fetch, net and tls, and counts each', () => {
    const out = run(`
      import net from 'node:net';
      import tls from 'node:tls';
      const results = [];
      try { await fetch('http://93.184.215.14/', { signal: AbortSignal.timeout(5000) }); results.push('fetch ok'); }
      catch (e) { results.push('fetch ' + (e.cause?.code ?? e.code)); }
      await new Promise((r) => net.connect(80, '1.1.1.1').on('error', (e) => { results.push('net ' + e.code); r(); }).on('connect', () => { results.push('net ok'); r(); }));
      await new Promise((r) => tls.connect({ host: '8.8.8.8', port: 443 }).on('error', (e) => { results.push('tls ' + e.code); r(); }).on('secureConnect', () => { results.push('tls ok'); r(); }));
      console.log(results.join(','));`);
    expect(out).toContain('fetch EGRESS_REFUSED,net EGRESS_REFUSED,tls EGRESS_REFUSED');
    expect(out).toContain('[egress-guard] refusals=3');
  });

  it('refuses a name that resolves off loopback', () => {
    // A name resolution is only attempted here; with no DNS the lookup errors, which also refuses.
    const out = run(`
      import net from 'node:net';
      await new Promise((r) => net.connect({ host: 'example.com', port: 443, lookup: (h, o, cb) => cb(null, [{ address: '93.184.215.14', family: 4 }]) })
        .on('error', (e) => { console.log('name ' + e.code); r(); }).on('connect', () => { console.log('name ok'); r(); }));`);
    expect(out).toContain('name EGRESS_REFUSED');
    expect(out).toContain('[egress-guard] refusals=1');
  });

  it('refuses to load in staging, prod or a production build', () => {
    for (const env of [{ ENV: 'prod' }, { ENV: 'staging' }, { NODE_ENV: 'production' }])
      expect(run('console.log("loaded")', env)).not.toContain('loaded');
  });
});
