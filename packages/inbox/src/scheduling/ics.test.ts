import { describe, expect, it } from 'vitest';
import { parseInvitation } from './ics.js';

const cal = (event: string, method = 'REQUEST'): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    ...event.split('\n'),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

describe('T-847 parseInvitation reads the calendar part as data', () => {
  it('reads time, zone, link, format and interviewers from a Google Calendar invite', () => {
    const inv = parseInvitation(
      cal(
        [
          'UID:abc123@google.com',
          'SEQUENCE:0',
          'DTSTART;TZID=America/Los_Angeles:20261230T090000',
          'DTEND;TZID=America/Los_Angeles:20261230T094500',
          'SUMMARY:Interview with Acme',
          'LOCATION:https://meet.google.com/abc-defg-hij',
          'ORGANIZER;CN=Dana Recruiter:mailto:dana@acme.example',
          'ATTENDEE;CN="Lee Engineer";ROLE=REQ-PARTICIPANT:mailto:lee@acme.example',
          'ATTENDEE;CN=Cole Candidate:mailto:me@gmail.example',
        ].join('\n'),
      ),
      { selfEmails: ['me@gmail.example'], trustLinks: true },
    );
    expect(inv).toEqual({
      method: 'request',
      organizer: 'dana@acme.example',
      uid: 'abc123@google.com',
      sequence: 0,
      cancelled: false,
      startsAt: new Date('2026-12-30T17:00:00Z'),
      endsAt: new Date('2026-12-30T17:45:00Z'),
      timeZone: 'America/Los_Angeles',
      location: 'https://meet.google.com/abc-defg-hij',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      format: 'video',
      interviewers: ['Dana Recruiter', 'Lee Engineer'],
    });
  });

  it('reads UTC times, folded lines and an on-site place', () => {
    const inv = parseInvitation(
      cal(
        'UID:u1\nSEQUENCE:2\nDTSTART:20270315T150000Z\nDTEND:20270315T160000Z\nLOCATION:100 Main Street\\, Suite 4\\nSan\n  Francisco',
      ),
      { selfEmails: [], trustLinks: true },
    );
    expect(inv?.startsAt).toEqual(new Date('2027-03-15T15:00:00Z'));
    expect(inv?.timeZone).toBeNull();
    expect(inv?.location).toBe('100 Main Street, Suite 4\nSan Francisco');
    expect(inv?.format).toBe('onsite');
    expect(inv?.sequence).toBe(2);
  });

  it('knows a Windows zone name and keeps the wall time across the clock change', () => {
    // 2027-03-14 is the US spring change: 09:00 that day is UTC-7, the day before UTC-8.
    const day = (d: string) =>
      parseInvitation(cal(`UID:w\nDTSTART;TZID=Pacific Standard Time:${d}T090000`), {
        selfEmails: [],
        trustLinks: true,
      });
    expect(day('20270313')?.startsAt).toEqual(new Date('2027-03-13T17:00:00Z'));
    expect(day('20270314')?.startsAt).toEqual(new Date('2027-03-14T16:00:00Z'));
    expect(day('20270314')?.timeZone).toBe('America/Los_Angeles');
  });

  it('does not guess: an unknown zone, a floating time or an all-day event has no start', () => {
    for (const start of [
      'DTSTART;TZID=Mars/Olympus:20261230T090000',
      'DTSTART:20261230T090000',
      'DTSTART;VALUE=DATE:20261230',
      'DTSTART:garbage',
      'DTSTART:20261340T090000Z',
    ])
      expect(
        parseInvitation(cal(`UID:g\n${start}`), { selfEmails: [], trustLinks: true })?.startsAt,
        start,
      ).toBeNull();
  });

  it('a cancellation is marked, by method or by status', () => {
    expect(
      parseInvitation(cal('UID:c\nDTSTART:20261230T150000Z', 'CANCEL'), {
        selfEmails: [],
        trustLinks: true,
      })?.cancelled,
    ).toBe(true);
    expect(
      parseInvitation(cal('UID:c\nSTATUS:CANCELLED\nDTSTART:20261230T150000Z'), {
        selfEmails: [],
        trustLinks: true,
      })?.cancelled,
    ).toBe(true);
  });

  it('keeps a meeting link only from a trusted sender and only on known hosts, over https', () => {
    const body = (loc: string) =>
      cal(`UID:l\nDTSTART:20261230T150000Z\nDESCRIPTION:Join ${loc} today\nLOCATION:Online`);
    const trusted = { selfEmails: [], trustLinks: true };
    expect(parseInvitation(body('https://acme.zoom.us/j/123?pwd=x'), trusted)?.meetingUrl).toBe(
      'https://acme.zoom.us/j/123?pwd=x',
    );
    expect(
      parseInvitation(body('https://acme.zoom.us/j/123'), { ...trusted, trustLinks: false })
        ?.meetingUrl,
    ).toBeNull();
    for (const bad of [
      'http://zoom.us/j/1',
      'https://zoom.us.evil.example/j/1',
      'https://evil.example/zoom.us/j/1',
      'https://zoom.us@evil.example/j/1',
      'https://zoom.us:444/j/1',
      'javascript:alert(1)',
    ])
      expect(parseInvitation(body(bad), trusted)?.meetingUrl, bad).toBeNull();
    // A phone dial-in is a phone interview, with no link.
    const phone = parseInvitation(
      cal('UID:p\nDTSTART:20261230T150000Z\nLOCATION:Phone call: +1 555 0100'),
      trusted,
    );
    expect(phone).toMatchObject({ format: 'phone', meetingUrl: null });
  });

  it('is bounded: oversize input, endless properties and names are cut, never thrown', () => {
    const attendees = Array.from(
      { length: 500 },
      (_, i) => `ATTENDEE;CN=Person ${String(i)}:mailto:p${String(i)}@x.example`,
    ).join('\n');
    const inv = parseInvitation(
      cal(`UID:${'u'.repeat(1000)}\nDTSTART:20261230T150000Z\n${attendees}`),
      {
        selfEmails: [],
        trustLinks: true,
      },
    );
    expect(inv?.uid.length).toBeLessThanOrEqual(255);
    expect(inv?.interviewers.length).toBeLessThanOrEqual(5);
    const huge = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDESCRIPTION:${'a'.repeat(5_000_000)}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    expect(() => parseInvitation(huge, { selfEmails: [], trustLinks: true })).not.toThrow();
  });

  it('returns null for text that is not a calendar with an event and a UID', () => {
    for (const text of ['', 'hello', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', cal('SUMMARY:no uid')])
      expect(parseInvitation(text, { selfEmails: [], trustLinks: true }), text).toBeNull();
  });
});
