/**
 * T-728 review condition 2: the process-level egress backstop for the system test, loaded with
 * `node --import ./tools/system-test/egress-guard.mjs` (dev and test only; the harness adds it).
 *
 * Every TCP connection in Node goes through net.Socket.prototype.connect, including tls.connect,
 * undici (global fetch), pg, Valkey clients and the AWS SDK. The wrapper lets a connection through
 * only when its address is loopback: a literal 127.0.0.0/8 or ::1, or a name whose every resolved
 * address is loopback. Unix sockets pass. Anything else is destroyed with an error and counted.
 *
 * UDP (dgram) is not wrapped: in these processes only DNS uses UDP, and a name is still refused
 * unless it resolves to loopback, so a lookup alone sends no application data off the machine.
 *
 * Each refusal prints `[egress-guard] refused <host>` on stderr, and the process prints
 * `[egress-guard] refusals=<n>` on exit; the harness asserts the total is 0.
 */
import dns from 'node:dns';
import net from 'node:net';

const MARK = '[egress-guard]';
let refusals = 0;

if (
  process.env.ENV === 'staging' ||
  process.env.ENV === 'prod' ||
  process.env.NODE_ENV === 'production'
)
  throw new Error(`${MARK} is for the dev/test system test only`);

/** @param {string} address */
export function isLoopbackAddress(address) {
  const a = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  const v4 = a.startsWith('::ffff:') ? a.slice(7) : a;
  return net.isIPv4(v4) && v4.split('.')[0] === '127';
}

function refuse(socket, host) {
  refusals += 1;
  process.stderr.write(`${MARK} refused ${String(host)}\n`);
  const err = Object.assign(new Error(`${MARK} refused a connection off loopback`), {
    code: 'EGRESS_REFUSED',
  });
  process.nextTick(() => socket.destroy(err));
  return socket;
}

/** dns.lookup that fails unless every address is loopback. */
function loopbackLookup(inner) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options;
    (inner ?? dns.lookup)(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return cb(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: 0 }];
      if (list.length === 0 || !list.every((x) => isLoopbackAddress(x.address))) {
        refusals += 1;
        process.stderr.write(`${MARK} refused ${String(hostname)}\n`);
        const e = Object.assign(new Error(`${MARK} refused a name off loopback`), {
          code: 'EGRESS_REFUSED',
        });
        return cb(e);
      }
      if (opts.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  };
}

const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  // net.connect and friends call this with one normalised array, [options, cb]; the public forms
  // are (options[, cb]), (port[, host][, cb]) and (path[, cb]).
  const [first] = args;
  let options;
  if (Array.isArray(first)) options = first[0];
  else if (first !== null && typeof first === 'object') options = first;
  else if (typeof first === 'string' && Number.isNaN(Number(first))) options = { path: first };
  else
    return refuseUnlessLoopbackHost(
      this,
      typeof args[1] === 'string' ? args[1] : 'localhost',
      args,
    );
  if (options === null || typeof options !== 'object') return original.apply(this, args);
  if (options.path !== undefined) return original.apply(this, args);
  const host = String(options.host ?? 'localhost');
  if (net.isIP(host.replace(/^\[|\]$/g, '')) !== 0) {
    if (!isLoopbackAddress(host)) return refuse(this, host);
    return original.apply(this, args);
  }
  options.lookup = loopbackLookup(options.lookup);
  return original.apply(this, args);
};

/** (port, host) form: a literal address must be loopback; a name goes through the loopback lookup. */
function refuseUnlessLoopbackHost(socket, host, args) {
  if (net.isIP(host) !== 0)
    return isLoopbackAddress(host) ? original.apply(socket, args) : refuse(socket, host);
  const cb = args.find((a) => typeof a === 'function');
  return original.call(socket, { port: args[0], host, lookup: loopbackLookup(undefined) }, cb);
}

process.on('exit', () => {
  process.stderr.write(`${MARK} refusals=${String(refusals)}\n`);
});

export const egressRefusals = () => refusals;
