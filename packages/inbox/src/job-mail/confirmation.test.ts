import { describe, expect, it } from 'vitest';
import { GMAIL_CONFIRMATION_SENDER, readGmailConfirmation } from './confirmation.js';

const good = {
  mail: {
    from: { name: 'Gmail Team', address: GMAIL_CONFIRMATION_SENDER },
    subject: 'Gmail Forwarding Confirmation - Receive Mail from jane.doe@gmail.com',
    text: 'jane.doe@gmail.com has requested to automatically forward mail to your email address f-abc@in.mail.example.\n\nConfirmation code: 123456789\n\nTo allow, click the link below: https://mail-settings.google.com/mail/vf-%5BANGjdJ%5D',
  },
  dmarcPass: true,
  isAccount: (c: string) => c === 'jane.doe@gmail.com',
} as never;
const change = (over: Record<string, unknown>) => ({ ...(good as object), ...over }) as never;
const mail = (over: Record<string, unknown>) =>
  change({ mail: { ...(good as { mail: object }).mail, ...over } });

describe('reading Gmail’s confirmation (T-1017)', () => {
  it('reads the code and nothing else', () => {
    expect(readGmailConfirmation(good)).toEqual({ code: '123456789' });
  });

  it('T-1017 AC 2: a forged sender, a failed DMARC, another account or no code shows nothing', () => {
    expect(readGmailConfirmation(change({ dmarcPass: false }))).toBeNull();
    expect(
      readGmailConfirmation(
        mail({
          from: { name: 'Gmail Team', address: 'forwarding-noreply@google.com.evil.example' },
        }),
      ),
    ).toBeNull();
    expect(
      readGmailConfirmation(mail({ from: { name: 'Gmail Team', address: 'someone@google.com' } })),
    ).toBeNull();
    expect(readGmailConfirmation(mail({ from: null }))).toBeNull();
    expect(
      readGmailConfirmation(change({ isAccount: (c: string) => c === 'other@gmail.com' })),
    ).toBeNull();
    expect(readGmailConfirmation(mail({ text: 'no code here' }))).toBeNull();
    expect(readGmailConfirmation(mail({ subject: 'Your verification code' }))).toBeNull();
  });

  it('the person’s +tag does not matter, as for any mailbox', () => {
    expect(
      readGmailConfirmation(
        mail({
          subject: 'Gmail Forwarding Confirmation - Receive Mail from jane.doe+jobs@gmail.com',
        }),
      ),
    ).toEqual({ code: '123456789' });
  });

  it('never returns the link', () => {
    expect(JSON.stringify(readGmailConfirmation(good))).not.toContain('google.com/mail');
  });
});
