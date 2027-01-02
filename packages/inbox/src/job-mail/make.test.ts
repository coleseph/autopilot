import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { jobsAddress, newLocalPart } from './make.js';

const zeros = (n: number) => new Uint8Array(n);

describe('new addresses for replies (T-1014)', () => {
  it.each([
    ['Jane Doe', 'jane.doe'],
    ['José María Núñez', 'jose.maria.nunez'],
    ["Siobhán O'Brien-Smith", 'siobhan.obrien.smith'],
    ['Łukasz Strauß', 'lukasz.strauss'],
    ['李 Wei', 'wei'],
    ['李小龙', 'mail'],
    ['', 'mail'],
    ['"<script>@evil.com\r\nBcc: x', 'script.evil.com.bcc.x'],
  ])('writes the name %j in plain letters', (name, plain) => {
    expect(newLocalPart('application', name, zeros)).toBe(`${plain}.aaaaaaaa`);
  });

  it('keeps whole words and stays under the 64 characters a mail server allows', () => {
    const long = newLocalPart('application', `${'Maximiliana '.repeat(3)}Featherstonehaugh`, zeros);
    expect(long).toBe('maximiliana.maximiliana.maximiliana.aaaaaaaa');
    expect(newLocalPart('application', 'x'.repeat(500), zeros)).toHaveLength(40 + 1 + 8);
  });

  it('has 40 random bits for an employer and 130 for a mail rule, without look-alikes', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    const chars = newLocalPart('forwarding', 'Jane', () => all).slice(2);
    expect(new Set(chars).size).toBe(32);
    expect(chars).not.toMatch(/[0o1l]/u);
    const app = new Set<string>();
    for (let i = 0; i < 500; i += 1) app.add(newLocalPart('application', 'Jane', randomBytes));
    expect(app.size).toBe(500);
    for (const a of app) expect(a).toMatch(/^jane\.[a-km-np-z2-9]{8}$/u);
    // The name never shows in the address that has to stay secret.
    expect(newLocalPart('forwarding', 'Jane', randomBytes)).toMatch(/^f-[a-km-np-z2-9]{26}$/u);
  });

  it('puts the tag of ADR-0005 on the account address, in place of one it has', () => {
    expect(jobsAddress('jane@example.com')).toBe('jane+jobs@example.com');
    expect(jobsAddress('jane+news@example.com')).toBe('jane+jobs@example.com');
  });
});
