// Fake answers for the event calls (T-837 part 2).
const EVENT = {
  id: '018f0000-0000-7000-8000-0000000000b1',
  kind: 'info_session',
  place: 'online',
  access: 'open',
  title: 'Spring info session',
  text: 'Meet the team.',
  address: null,
  timeZone: 'America/New_York',
  viewerTimeZone: null,
  startsAt: '2027-03-15T17:00:00.000Z',
  endsAt: '2027-03-15T18:00:00.000Z',
  capacity: 100,
  ended: false,
  registration: null,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/events$/u, { events: [EVENT] }],
  [/^GET \/v1\/events\/[^/]+$/u, EVENT],
  [
    /^POST \/v1\/events\/[^/]+\/registration$/u,
    { ...EVENT, registration: { id: EVENT.id, state: 'registered' } },
  ],
  [/^DELETE \/v1\/events\/[^/]+\/registration$/u, { ok: true }],
  [
    /^GET \/v1\/events\/[^/]+\/calendar$/u,
    { filename: 'event.ics', ics: 'BEGIN:VCALENDAR', googleUrl: 'https://calendar.google.com/x' },
  ],
  [
    /^GET \/v1\/events\/[^/]+\/slots$/u,
    {
      slots: [
        {
          slotId: EVENT.id,
          startsAt: '2027-03-15T17:10:00.000Z',
          employer: 'Acme',
          status: 'open',
          bookingId: null,
          entryId: null,
        },
      ],
    },
  ],
  [/^POST \/v1\/events\/[^/]+\/slots\/[^/]+\/booking$/u, { bookingId: EVENT.id }],
  [/^DELETE \/v1\/events\/[^/]+\/bookings\/[^/]+$/u, { ok: true }],
  [/^POST \/v1\/events\/[^/]+\/slots\/[^/]+\/waitlist$/u, { entryId: EVENT.id }],
  [/^DELETE \/v1\/events\/[^/]+\/waitlist\/[^/]+$/u, { ok: true }],
  [/^POST \/v1\/events\/[^/]+\/waitlist\/[^/]+\/take$/u, { bookingId: EVENT.id }],
];
