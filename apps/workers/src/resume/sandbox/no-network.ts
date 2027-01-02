/**
 * In-process network denial for the local sandbox (docs/design/T-203.md section 4.2). Node 22's
 * permission model does not cover the network, so every client entry point is replaced before
 * any extractor library is loaded. Production adds a second, independent layer: the Lambda has
 * no route and no egress rules (section 4.1).
 */
import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

export const NETWORK_DENIED = 'sandbox_network_denied';

function deny(): never {
  throw new Error(NETWORK_DENIED);
}

function replace(target: object, keys: readonly string[]): void {
  for (const key of keys) {
    Object.defineProperty(target, key, { value: deny, writable: false, configurable: false });
  }
}

export function installNoNetwork(): void {
  replace(net, ['connect', 'createConnection', 'createServer']);
  replace(net.Socket.prototype, ['connect']);
  replace(net.Server.prototype, ['listen']);
  replace(tls, ['connect', 'createServer']);
  replace(dgram.Socket.prototype, ['bind', 'connect', 'send', 'sendto']);
  replace(dgram, ['createSocket', 'Socket']);
  replace(http, ['request', 'get', 'createServer']);
  replace(https, ['request', 'get', 'createServer']);
  replace(http2, ['connect', 'createServer', 'createSecureServer']);
  // Every lookup by name, and the resolver classes that carry the same calls.
  for (const api of [dns, dns.promises])
    replace(
      api,
      Object.keys(api).filter((key) => /^(lookup|resolve|reverse|Resolver)/.test(key)),
    );
  Object.defineProperty(globalThis, 'fetch', { value: deny, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'WebSocket', {
    value: deny,
    writable: false,
    configurable: false,
  });
  // ESM named imports of builtins are snapshots; refresh them from the patched objects.
  syncBuiltinESMExports();
}
