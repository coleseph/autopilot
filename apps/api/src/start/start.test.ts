/** T-863 part 3 without a database: the meter's numbers, the switch and the limits' configuration. */
import { MemoryKv } from '@autopilot/kv';
import { describe, expect, it } from 'vitest';
import { BootSchema } from '../config';
import { createOpenSwitch } from './build';
import { createStartMeter, StartLimits } from './meter';

const limits = StartLimits.parse({});
const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `job-${String(from + i)}`);

describe('T-863 D8 the meter', () => {
  it('T-863 AC 7: the 601st count of an address is refused whoever asks; another address is served', async () => {
    const meter = createStartMeter(new MemoryKv(), limits);
    const ask = (i: number, address: string) => meter.count({ id: `g${String(i)}`, address });
    for (let i = 0; i < 600; i += 1) expect(await ask(i, 'ip:a')).not.toHaveProperty('refused');
    expect(await ask(600, 'ip:a')).toEqual({ refused: 'limit' });
    expect(await ask(601, 'ip:b')).not.toHaveProperty('refused');
  });

  it('gives a visitor 60 counts a day and 20 messages', async () => {
    const clock = { ms: 0 };
    const meter = createStartMeter(new MemoryKv(() => clock.ms), limits);
    const guest = { id: 'g', address: 'ip:a' };
    for (let i = 0; i < 60; i += 1) expect(await meter.count(guest)).not.toHaveProperty('refused');
    expect(await meter.count(guest)).toEqual({ refused: 'limit' });
    for (let i = 0; i < 20; i += 1) expect(await meter.message(guest)).toBe(true);
    expect(await meter.message(guest)).toBe(false);
    clock.ms += 86_400_001;
    expect(await meter.count(guest)).not.toHaveProperty('refused');
  });

  it('T-863 AC 7: shows 25 different jobs to a visitor and 250 to an address; the same ones again are free', async () => {
    const meter = createStartMeter(new MemoryKv(), limits);
    const guest = { id: 'g', address: 'ip:a' };
    expect(await meter.jobs(guest, ids(26))).toEqual({ ids: ids(25) });
    expect(await meter.jobs(guest, ids(25))).toEqual({ ids: ids(25) });
    expect(await meter.jobs(guest, ids(1, 40))).toEqual({ refused: 'limit' });
    for (let i = 1; i < 10; i += 1)
      expect(await meter.jobs({ id: `g${String(i)}`, address: 'ip:a' }, ids(25, i * 25))).toEqual({
        ids: ids(25, i * 25),
      });
    expect(await meter.jobs({ id: 'last', address: 'ip:a' }, ids(5, 900))).toEqual({
      refused: 'limit',
    });
  });

  it('charges nobody without a signed address', async () => {
    const meter = createStartMeter(new MemoryKv(), StartLimits.parse({ counts: 1 }));
    const guest = { id: 'g', address: null };
    expect(await meter.count(guest)).toEqual({ refused: 'unavailable' });
    expect(await meter.jobs(guest, ids(1))).toEqual({ refused: 'unavailable' });
    expect(await meter.count({ id: 'g', address: 'ip:a' })).not.toHaveProperty('refused');
  });
});

describe('the start_chat switch', () => {
  it('is read every 15 seconds, and a failed read closes and is tried again', async () => {
    let now = 0;
    let next: () => Promise<boolean> = () => Promise.resolve(true);
    let reads = 0;
    const isOpen = createOpenSwitch(
      () => {
        reads += 1;
        return next();
      },
      () => now,
    );
    expect([await isOpen(), await isOpen(), reads]).toEqual([true, true, 1]);
    now = 15_000;
    next = () => Promise.reject(new Error('down'));
    expect(await isOpen()).toBe(false);
    next = () => Promise.resolve(false);
    expect([await isOpen(), await isOpen(), reads]).toEqual([false, false, 3]);
  });
});

describe('START_LIMITS', () => {
  const parse = (raw?: string) => BootSchema.shape.START_LIMITS.safeParse(raw);
  it('changes one number and keeps the rest; a typo or bad JSON stops the boot', () => {
    expect(parse().data).toEqual({
      messages: 20,
      counts: 60,
      addressCounts: 600,
      jobs: 25,
      addressJobs: 250,
    });
    expect(parse('{"counts":80}').data).toMatchObject({ counts: 80, jobs: 25 });
    for (const bad of ['{"count":80}', 'x', '[]', '{"counts":-1}'])
      expect(parse(bad).success, bad).toBe(false);
  });
});
