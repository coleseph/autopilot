import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { SesError } from '@autopilot/inbox';
import { describe, expect, it } from 'vitest';
import { createSesSend, mapSesError } from './ses-send.js';

const named = (name: string, message = 'x'): Error => Object.assign(new Error(message), { name });

describe('createSesSend', () => {
  it('sends raw with the set, tenant and tags, and the recipient only in Destination', async () => {
    const sent: SendEmailCommand[] = [];
    const send = createSesSend({
      client: { send: (c) => (sent.push(c), Promise.resolve({})) },
      from: 'replies@fwd.mail.test',
      configurationSet: 'fwd-set',
      tenant: 'fwd-tenant',
    });
    await send(Buffer.from('raw'), 'me@example.org', { forward: 'id-1', try: 2 });
    const i = sent[0]?.input;
    expect(i).toMatchObject({
      FromEmailAddress: 'replies@fwd.mail.test',
      Destination: { ToAddresses: ['me@example.org'] },
      ConfigurationSetName: 'fwd-set',
      TenantName: 'fwd-tenant',
      EmailTags: [
        { Name: 'forward', Value: 'id-1' },
        { Name: 'try', Value: '2' },
      ],
    });
    expect(JSON.stringify({ ...i, Content: undefined, Destination: undefined })).not.toContain(
      'me@example.org',
    );
  });
  it('maps SES errors to four words and never keeps the text', () => {
    expect(mapSesError(named('TooManyRequestsException')).failure).toBe('throttled');
    expect(mapSesError(named('SendingPausedException')).failure).toBe('paused');
    expect(mapSesError(named('AbortError')).failure).toBe('timeout');
    const refused = mapSesError(named('MessageRejected', 'Email address is not verified: a@b.c'));
    expect(refused).toMatchObject({ failure: 'refused', code: 'MessageRejected' });
    expect(refused.message).not.toContain('a@b.c');
  });
  it('a refused form is told from a refused address', async () => {
    const send = createSesSend({
      client: { send: () => Promise.reject(named('MessageRejected', 'Attachment rejected')) },
      from: 'f@x.test',
      configurationSet: 's',
    });
    await expect(send(Buffer.from('r'), 'a@b.c', { forward: 'i', try: 1 })).rejects.toEqual(
      new SesError('refused', 'MessageTooLarge'),
    );
  });
});
