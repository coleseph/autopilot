import { formatInterviewTime, scheduleIso } from './time';

describe('interview times (T-927 AC 2)', () => {
  it('T-927 AC 2: names the time zone next to the time', () => {
    expect(formatInterviewTime('2026-12-30T23:00:00.000Z', 'America/Los_Angeles')).toMatch(
      /3:00\s?PM PST$/u,
    );
    expect(formatInterviewTime('2026-07-01T19:00:00.000Z', 'America/New_York')).toMatch(
      /3:00\s?PM EDT$/u,
    );
  });

  it('turns a time typed in the phone zone into UTC, with the offset of that day', () => {
    // New York: UTC-5 in winter, UTC-4 in summer (getTimezoneOffset is minutes behind UTC).
    const offset = jest.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (
      this: Date,
    ) {
      return this.getMonth() >= 3 && this.getMonth() <= 9 ? 240 : 300;
    });
    expect(scheduleIso('2026-12-30', '15:00')).toBe('2026-12-30T20:00:00.000Z');
    expect(scheduleIso('2026-07-01', '15:00')).toBe('2026-07-01T19:00:00.000Z');
    expect(scheduleIso(' 2026-12-30 ', ' 09:05 ')).toBe('2026-12-30T14:05:00.000Z');
    offset.mockRestore();
  });

  it('refuses anything that is not a real date and time', () => {
    for (const [d, t] of [
      ['', '15:00'],
      ['2026-12-30', ''],
      ['12/30/2026', '15:00'],
      ['2026-12-30', '3pm'],
      ['2026-02-30', '10:00'],
      ['2026-13-01', '10:00'],
      ['2026-12-30', '24:00'],
      ['2026-12-30', '10:61'],
    ] as const) {
      expect(scheduleIso(d, t)).toBeNull();
    }
  });
});
