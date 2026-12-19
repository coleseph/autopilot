/** Test signer for Pub/Sub push OIDC tokens (RS256), and the JWKS that trusts it. */
import { generateKeyPairSync, sign } from 'node:crypto';
import type { JwksSource, PushConfig } from '../push.js';

export const PUSH: PushConfig = {
  audience: 'https://api.autopilot.test/v1/webhooks/gmail',
  serviceAccountEmail: 'gmail-push@autopilot-test.iam.gserviceaccount.com',
  subscription: 'projects/autopilot-test/subscriptions/gmail-push',
};

export function pushSigner(kid = 'k1') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwks: JwksSource = { key: (k) => Promise.resolve(k === kid ? publicKey : null) };
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  function token(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
    const now = Math.floor(Date.now() / 1000);
    const h = enc({ alg: 'RS256', kid, typ: 'JWT', ...header });
    const p = enc({
      iss: 'https://accounts.google.com',
      aud: PUSH.audience,
      email: PUSH.serviceAccountEmail,
      email_verified: true,
      iat: now,
      exp: now + 3600,
      ...claims,
    });
    const sig = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
    return `Bearer ${h}.${p}.${sig}`;
  }
  function body(
    emailAddress: string,
    historyId: string | number,
    subscription = PUSH.subscription,
  ) {
    return {
      message: {
        data: enc({ emailAddress, historyId }),
        messageId: '136969346945',
        publishTime: '2026-12-19T00:00:00Z',
      },
      subscription,
    };
  }
  return { jwks, token, body };
}
