# ADR-0032 — Mobile step-up goes through the system browser; pairing needs a fresh sign-in

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** lane O2 (T-901), reviewed by the watchdog on PR #517 and on each build PR
- **Source:** T-901 (docs/design/T-901.md sections 2.1 to 2.3); amends ADR-0029 points 2 and 4

## Context

ADR-0029 reserved the `mobile` audience. Two of its points don't fit the system we have:

- **Point 4 (step-up)** has the app make a WebAuthn assertion through the platform passkey API and the API check it like a web step-up. That can't work. Passkeys are registered with WorkOS (ADR-0006), so our API holds no public key to check an assertion against. WorkOS documents passkeys only as an AuthKit sign-in method, and documents no endpoint that verifies an assertion made in a native app.
- **Point 2 (pairing)** requires step-up on the web side before a phone pairs. Our WorkOS environment already requires MFA at sign-in, so a fresh sign-in has both factors. Requiring step-up as well would make adding a phone harder than signing in a browser, with no gain.
- Neither point covers what happens to a browser session that the pairing or step-up flow itself starts. On Android, Custom Tabs can't be ephemeral, so that session would outlive the flow.

## Options

1. Keep ADR-0029 as written and wait for a WorkOS native passkey API.
2. Step up in the system browser with the existing web step-up, ending in a short grant bound to the phone's pairing. Pair after a fresh sign-in. End any session the flow itself created.
3. Register a second, app-only passkey with our own API.

## Decision

Option 2. Option 1 blocks every sensitive action on the phone indefinitely. Option 3 adds a credential store of our own next to WorkOS (ADR-0006).

1. **Step-up (replaces ADR-0029 point 4).**
   - The phone asks for a single-use ticket (120 s) bound to its user, its pairing and a PKCE challenge.
   - It opens the web step-up page in `ASWebAuthenticationSession` or a Custom Tab, never a web view.
   - The page steps up as the web does today. Only the ticket's own user can then trade it for a one-time code (60 s).
   - The phone exchanges the code and its verifier for a grant JWT. The grant has its own audience, `autopilot-mobile-step-up`, is bound to `sub` and `pid`, and expires 300 s after the browser step-up.
   - The phone sends the grant as `X-AP-Step-Up`. A grant for another pairing is ignored and audited.
   - Rule 8 becomes: step-up routes allow `web`, and allow `mobile` only through this grant. The extension never steps up.
2. **Pairing (amends ADR-0029 point 2).**
   - Pairing needs a web sign-in no older than 300 s and is not a step-up route.
   - Every phone pairing queues the new-device notice (`notify.new_phone`) in the pairing's own transaction. It skips the browser notice's hourly cap (T-510 CO-21 D6) on purpose:
     - A pairing is a lasting credential (up to 180 days), so each one is reported on its own, and none is folded into a later summary.
     - Volume is already bounded: each pairing needs a web sign-in no older than 300 s, a PKCE code, a fresh device key and the auth rate limit on `pair/start`.
     - A re-pair from the same install replaces the old pairing rather than adding one.
   - Phones appear in the device list with revoke.
   - A phone may revoke itself without step-up. Revoking any other device needs the grant.
3. **Device-bound refresh** (added to ADR-0029 point 3). A refresh needs a DPoP-style proof signed by a non-exportable P-256 key in the Secure Enclave or StrongBox, so a copied refresh token alone is refused. Refresh tokens expire 30 days after last use and 180 days after pairing.
4. **Leftover session.**
   - On iOS the flow's browser session is ephemeral.
   - On every platform, the web ends a session that the flow itself created once the code is minted. It keeps a session the user already had.
   - T-902 builds this on the web pages.

## Consequences

- Sensitive actions on the phone cost one browser round trip, and use the same step-up UI and factors as the web.
- The grant is a third signed token kind. It can't be used as an access token, which is tested in `apps/api/test/auth/mobile-step-up.test.ts`.
- The threat register gains two mobile rows under AUT:
  - TM-AUT-04: a stolen refresh token from a phone.
  - TM-AUT-05: a fresh web session used to pair an attacker's phone.
    Both residuals are Low.
- `MOBILE_REDIRECT_URIS` must be set, and required in prod, before the app ships (T-902 and T-906). Until then mobile pairing is off.
- If WorkOS later documents a native passkey verification API, a new ADR can replace point 1. The grant header and rule 8 stay the same.

## Unblocks

T-902, T-906, T-910
