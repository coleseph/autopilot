/**
 * SHA-256 of a string, in plain TypeScript, so packages/core can hash without a platform module
 * (it runs on the phone and in the API alike). Checked against node:crypto in the tests.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const at = (a: Uint32Array, i: number): number => a[i] ?? 0;
const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const total = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[data.length] = 0x80;
  // The length in bits, as two words; setUint32 wraps, so the low word needs no mask.
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, data.length / 0x2000_0000);
  view.setUint32(total - 4, data.length * 8);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  // s holds a..h; storing into a Uint32Array wraps every sum to 32 bits.
  const s = new Uint32Array(8);
  for (let off = 0; off !== total; off += 64) {
    for (let i = 0; i !== 16; i += 1) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i !== 64; i += 1) {
      const x = at(w, i - 15);
      const y = at(w, i - 2);
      w[i] =
        at(w, i - 16) +
        (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) +
        at(w, i - 7) +
        (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10));
    }
    s.set(h);
    for (let i = 0; i !== 64; i += 1) {
      const e = at(s, 4);
      const t1 =
        at(s, 7) +
        (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
        ((e & at(s, 5)) ^ (~e & at(s, 6))) +
        at(K, i) +
        at(w, i);
      const a = at(s, 0);
      const t2 =
        (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) +
        ((a & at(s, 1)) ^ (a & at(s, 2)) ^ (at(s, 1) & at(s, 2)));
      s.copyWithin(1, 0, 7);
      s[4] = at(s, 4) + t1;
      s[0] = t1 + t2;
    }
    h.set(h.map((x, i) => x + at(s, i)));
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}
