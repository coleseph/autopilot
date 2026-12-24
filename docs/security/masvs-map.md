# MASVS v2 map (mobile app)

Every OWASP MASVS 2.1.0 control, mapped to the roadmap items that meet it in the mobile app, or marked N/A with the reason. Generated from `register/masvs_map.py` and the vendored `masvs/masvs-2.1.0-en.csv` by `tools/gen.py`. The mobile launch gate (T-943) checks each mapped control against the built app.

MASVS text © OWASP Foundation, CC BY-SA 4.0 (https://github.com/OWASP/masvs).

Mapped: 19. N/A at launch: 5.

## MASVS-STORAGE Storage

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-STORAGE-1: The app securely stores sensitive data. | T-911 Protect data on the device, T-910 Session on the phone: sign-in, token storage, refresh and sign-out | Server data lives in memory only, with no query persister and the iOS NSURLCache disk capacity set to 0 (T-911 R1). Only the refresh token, the pairing id and two settings (app lock, theme) go in expo-secure-store, WHEN_UNLOCKED_THIS_DEVICE_ONLY, through a wrapper with a closed, Zod-validated key list and no generic setItem (R2, T-907 theme key). Backups exclude app data (R8). Practice audio is file-protected and deleted on every exit path (T-928). | `docs/design/T-911.md`, `docs/design/T-928.md` |
| MASVS-STORAGE-2: The app prevents leakage of sensitive data. | T-911 Protect data on the device, T-923 Answers, self-identification and voice profile, T-936 Crash and health reporting without a third party | S3 values are masked by default and re-mask after 2 minutes or on background (R6); capture is blocked or masked while S2 answer-bank or S3 values show (R5); the clipboard is opt-in, expiring and local-only (R7); sensitive inputs turn off autocorrect and autofill (R11); logs take ids and enums only and release builds print nothing (R12); client events carry no free text (T-936 section 1). | `docs/design/T-911.md`, `docs/design/T-936.md` |

## MASVS-CRYPTO Cryptography

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-CRYPTO-1: The app employs current strong cryptography and uses it according to industry best practices. | T-911 Protect data on the device, T-901 Mobile audience in the API: pairing, tokens and step-up | The app implements no cryptography of its own: TLS is the platform's (R9), DPoP proofs are ES256 signatures made by the platform key store (R3, T-901 T2b), and PKCE and state use the platform random source (T-910). User data is encrypted on the server (T-104). | `docs/design/T-911.md`, `docs/design/T-901.md` |
| MASVS-CRYPTO-2: The app performs key management according to industry best practices. | T-911 Protect data on the device, T-901 Mobile audience in the API: pairing, tokens and step-up | The device key is a non-exportable P-256 key generated in the Secure Enclave or StrongBox (TEE fallback), used only to sign DPoP proofs, never crossing the bridge, and deleted at sign-out (R3). No key, API secret or store credential ships in the app binary. | `docs/design/T-911.md` |

## MASVS-AUTH Authentication and Authorization

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-AUTH-1: The app uses secure authentication and authorization protocols and follows the relevant best practices. | T-901 Mobile audience in the API: pairing, tokens and step-up, T-902 Web hand-off pages for the app: sign-in, step-up, Gmail return and link association, T-910 Session on the phone: sign-in, token storage, refresh and sign-out | Sign-in runs in the system browser (ASWebAuthenticationSession, Custom Tabs) with PKCE and state, returns over a verified HTTPS link to an exact allowlisted redirect, and ends in a mobile-audience token: 15-minute access token in memory, a rotating, device-bound refresh token (30 days idle, 180 absolute) whose reuse revokes the pairing. The API is the authority on every route (ADR-0029). | `docs/design/T-901.md`, `docs/adr/0029-native-app-client-contract.md` |
| MASVS-AUTH-2: The app performs local authentication securely according to the platform best practices. | T-911 Protect data on the device | The optional app lock uses expo-local-authentication only to gate the UI, and clears the in-memory cache on lock (R10). No credential is unlocked by a local biometric result, so a bypass yields an empty screen that must refetch with the token. | `docs/design/T-911.md` |
| MASVS-AUTH-3: The app secures sensitive operations with additional authentication. | T-901 Mobile audience in the API: pairing, tokens and step-up, T-913 Step-up on the phone: confirm it is you, then finish the action | Sensitive routes need step-up in the system browser, ending in a 5-minute grant bound to the pairing id and sent as X-AP-Step-Up; the API checks it the same way as web step-up. | `docs/design/T-901.md` |

## MASVS-NETWORK Network Communication

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-NETWORK-1: The app secures all network traffic according to the current best practices. | T-911 Protect data on the device, T-903 Expo app scaffold, repo rules and CI | HTTPS only: ATS at its defaults with no exceptions, usesCleartextTraffic false and a network security config that trusts system CAs only; a CI check reads the built prod manifest and Info.plist (R9). The API sends HSTS. | `docs/design/T-911.md` |
| MASVS-NETWORK-2: The app performs identity pinning for all remote endpoints under the developer's control. | N/A | Out at launch (MD-11, T-911 section 3): a pin turns a certificate change into an outage for every phone that has not updated, and MD-07 rules out over-the-air fixes. The device-bound refresh token limits what an interception gains (TM-APP-07). | |

## MASVS-PLATFORM Platform Interaction

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-PLATFORM-1: The app uses IPC mechanisms securely. | T-915 Open links from email and the web in the app, T-902 Web hand-off pages for the app: sign-in, step-up, Gmail return and link association, T-910 Session on the phone: sign-in, token storage, refresh and sign-out | The only inbound IPC is links: claimed HTTPS App Links and Universal Links verified by the association files (no custom schemes); a link opens a screen, never writes, and ids are validated as UUIDs (T-915). T-903 keeps every Android component but the launcher activity unexported, and the app has no share extension or content provider. | `docs/plan/mobile/04_ROADMAP.md` |
| MASVS-PLATFORM-2: The app uses WebViews securely. | T-903 Expo app scaffold, repo rules and CI, T-920 Ready on your computer, and the copy sheet for manual jobs | The app has no WebView: sign-in and step-up use the system browser session, employer pages open in the system browser, and a lint rule bans WebView imports (doc 06 of the mobile plan). | `docs/plan/mobile/06_QUALITY.md` |
| MASVS-PLATFORM-3: The app uses the user interface securely. | T-911 Protect data on the device, T-935 Notifications on the phone | The app-switcher snapshot is covered (R4), capture is blocked or masked for sensitive values (R5), S3 masks by default (R6), and notifications show only localized fixed text chosen by kind, never job, company or email text (T-934, T-935). | `docs/design/T-911.md`, `docs/design/T-934.md` |

## MASVS-CODE Code Quality

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-CODE-1: The app requires an up-to-date platform version. | T-903 Expo app scaffold, repo rules and CI | Minimum OS is iOS 17.4 and Android 10 (MD-05), set in the app config and checked in CI. | `docs/plan/mobile/02_DECISIONS.md` |
| MASVS-CODE-2: The app has a mechanism for enforcing app updates. | T-914 Minimum app version and forced update | The API refuses builds below mobile.min_version per platform with a 426, failing closed; the app shows only an update page (T-914). No over-the-air JavaScript updates (MD-07). | `docs/plan/mobile/04_ROADMAP.md` |
| MASVS-CODE-3: The app only uses software components without known vulnerabilities. | T-903 Expo app scaffold, repo rules and CI, T-939 Build, signing and store release pipeline | Frozen lockfile, osv-scanner and dependency review as for the rest of the repo (T-003), native dependencies locked (T-939 D13), and the release blocked on a red scan. | `docs/design/T-939.md` |
| MASVS-CODE-4: The app validates and sanitizes all untrusted inputs. | T-904 Shared client package: typed calls, outcomes and view models for web and mobile, T-915 Open links from email and the web in the app | Every API response is Zod-parsed by the shared client before use (T-904); link parameters are validated before navigation (T-915); the app renders no HTML or Markdown from data. | `docs/design/T-904.md` |

## MASVS-RESILIENCE Resilience Against Reverse Engineering and Tampering

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-RESILIENCE-1: The app validates the integrity of the platform. | N/A | Out at launch (MD-11, T-911 section 3): root and jailbreak detection is bypassed by stock tooling and blocks legitimate users on custom ROMs. Our controls do not depend on platform integrity for other users: the API enforces every rule (TM-APP-09). App Attest and Play Integrity are later hardening. | |
| MASVS-RESILIENCE-2: The app implements anti-tampering mechanisms. | N/A | Out at launch (MD-11): a repackaged app gains nothing the API does not already refuse, because the app holds no secret and no rule (ADR-0029 point 6, TM-APP-09). Store signing and store distribution are the integrity controls (T-939). | |
| MASVS-RESILIENCE-3: The app implements anti-static analysis mechanisms. | N/A | Out at launch (MD-11): the app holds no secret, model, key or proprietary rule worth hiding; the release bundle is minified by the standard Metro and Hermes build only. | |
| MASVS-RESILIENCE-4: The app implements anti-dynamic analysis techniques. | N/A | Out at launch (MD-11): anti-debugging protects nothing the API does not enforce, for the same reasons as MASVS-RESILIENCE-2. | |

## MASVS-PRIVACY Privacy

| Control | Items | How the app meets it, or why N/A | Evidence |
|---|---|---|---|
| MASVS-PRIVACY-1: The app minimizes access to sensitive data and resources. | T-928 Interview practice with voice, T-935 Notifications on the phone, T-942 Store listings and review package | The only runtime permissions are the microphone, asked when practice starts (T-928), and notifications, asked after the user opts in (T-935). Every manifest permission has a reason and a screen that uses it (T-942 test). No location, contacts, photos or tracking. | `docs/design/T-928.md` |
| MASVS-PRIVACY-2: The app prevents identification of the user. | T-936 Crash and health reporting without a third party, T-934 Native push on the server: APNs and FCM | No advertising id, analytics, attribution or crash SDK (MD-09). Client events carry no user link (T-936 D2). Push goes directly to APNs and FCM with no text and no relay. | `docs/design/T-936.md`, `docs/adr/0030-mobile-app-react-native-expo.md` |
| MASVS-PRIVACY-3: The app is transparent about data collection and usage. | T-924 Consent to AI data use, on web and mobile, T-942 Store listings and review package | The AI data-use consent screen comes before any data goes to a model provider (T-924). Apple privacy labels and Google data safety answers are generated from the classification register and fail when stale (T-942). The privacy policy covers the app (docs/legal/privacy-policy.md). | `docs/design/T-924.md`, `docs/legal/privacy-policy.md` |
| MASVS-PRIVACY-4: The app offers user control over their data. | T-932 Settings: export and delete my data, T-931 Settings: security and support access, T-924 Consent to AI data use, on web and mobile | Export and delete my data from the phone (T-932), revoke this or any other device (T-931), and withdraw AI consent (T-924), each the same API route as web. | `docs/design/T-924.md` |
