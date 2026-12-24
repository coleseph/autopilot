"""OWASP MASVS v2 map for the mobile app (T-940). Every control in masvs/masvs-2.1.0-en.csv appears here.

Each entry is either
  dict(items=[...], control="how the app meets it", evidence=[...])  or
  dict(na="why it does not apply, or why it is out at launch, and where that was decided").
items must be roadmap items (main plan or docs/plan/mobile). evidence lists repo paths (tests, configs, design
sections) and may stay empty until the owning item is built; the mobile launch gate (T-943) checks every
mapped control against the built app and fails while a control has no evidence.
tools/check.py verifies that every control is present, that nothing unknown is, and that each entry has items
and a control text, or a reason.
"""

MASVS = {
    # --- Storage
    "MASVS-STORAGE-1": dict(
        items=["T-911", "T-910"],
        control="Server data lives in memory only, with no query persister and the iOS NSURLCache disk capacity set "
                "to 0 (T-911 R1). Only the refresh token, the pairing id and two settings (app lock, theme) go in "
                "expo-secure-store, WHEN_UNLOCKED_THIS_DEVICE_ONLY, through a wrapper with a closed, Zod-validated key list and no generic "
                "setItem (R2, T-907 theme key). Backups exclude app data (R8). Practice audio is file-protected and "
                "deleted on every exit path (T-928).",
        evidence=["docs/design/T-911.md", "docs/design/T-928.md"]),
    "MASVS-STORAGE-2": dict(
        items=["T-911", "T-923", "T-936"],
        control="S3 values are masked by default and re-mask after 2 minutes or on background (R6); capture is blocked "
                "or masked while S2 answer-bank or S3 values show (R5); the clipboard is opt-in, expiring and "
                "local-only (R7); sensitive inputs turn off autocorrect and autofill (R11); logs take ids and enums "
                "only and release builds print nothing (R12); client events carry no free text (T-936 section 1).",
        evidence=["docs/design/T-911.md", "docs/design/T-936.md"]),
    # --- Cryptography
    "MASVS-CRYPTO-1": dict(
        items=["T-911", "T-901"],
        control="The app implements no cryptography of its own: TLS is the platform's (R9), DPoP proofs are ES256 "
                "signatures made by the platform key store (R3, T-901 T2b), and PKCE and state use the platform "
                "random source (T-910). User data is encrypted on the server (T-104).",
        evidence=["docs/design/T-911.md", "docs/design/T-901.md"]),
    "MASVS-CRYPTO-2": dict(
        items=["T-911", "T-901"],
        control="The device key is a non-exportable P-256 key generated in the Secure Enclave or StrongBox (TEE "
                "fallback), used only to sign DPoP proofs, never crossing the bridge, and deleted at sign-out (R3). "
                "No key, API secret or store credential ships in the app binary.",
        evidence=["docs/design/T-911.md"]),
    # --- Authentication and authorization
    "MASVS-AUTH-1": dict(
        items=["T-901", "T-902", "T-910"],
        control="Sign-in runs in the system browser (ASWebAuthenticationSession, Custom Tabs) with PKCE and state, "
                "returns over a verified HTTPS link to an exact allowlisted redirect, and ends in a mobile-audience "
                "token: 15-minute access token in memory, a rotating, device-bound refresh token (30 days idle, 180 "
                "absolute) whose reuse revokes the pairing. The API is the authority on every route (ADR-0029).",
        evidence=["docs/design/T-901.md", "docs/adr/0029-native-app-client-contract.md"]),
    "MASVS-AUTH-2": dict(
        items=["T-911"],
        control="The optional app lock uses expo-local-authentication only to gate the UI, and clears the in-memory "
                "cache on lock (R10). No credential is unlocked by a local biometric result, so a bypass yields an "
                "empty screen that must refetch with the token.",
        evidence=["docs/design/T-911.md"]),
    "MASVS-AUTH-3": dict(
        items=["T-901", "T-913"],
        control="Sensitive routes need step-up in the system browser, ending in a 5-minute grant bound to the pairing "
                "id and sent as X-AP-Step-Up; the API checks it the same way as web step-up.",
        evidence=["docs/design/T-901.md"]),
    # --- Network
    "MASVS-NETWORK-1": dict(
        items=["T-911", "T-903"],
        control="HTTPS only: ATS at its defaults with no exceptions, usesCleartextTraffic false and a network security "
                "config that trusts system CAs only; a CI check reads the built prod manifest and Info.plist (R9). "
                "The API sends HSTS.",
        evidence=["docs/design/T-911.md"]),
    "MASVS-NETWORK-2": dict(
        na="Out at launch (MD-11, T-911 section 3): a pin turns a certificate change into an outage for every phone "
           "that has not updated, and MD-07 rules out over-the-air fixes. The device-bound refresh token limits what "
           "an interception gains (TM-APP-07)."),
    # --- Platform interaction
    "MASVS-PLATFORM-1": dict(
        items=["T-915", "T-902", "T-910"],
        control="The only inbound IPC is links: claimed HTTPS App Links and Universal Links verified by the "
                "association files (no custom schemes); a link opens a screen, never writes, and ids are validated as "
                "UUIDs (T-915). T-903 keeps every Android component but the launcher activity unexported, and the app "
                "has no share extension or content provider.",
        evidence=["docs/plan/mobile/04_ROADMAP.md"]),
    "MASVS-PLATFORM-2": dict(
        items=["T-903", "T-920"],
        control="The app has no WebView: sign-in and step-up use the system browser session, employer pages open in "
                "the system browser, and a lint rule bans WebView imports (doc 06 of the mobile plan).",
        evidence=["docs/plan/mobile/06_QUALITY.md"]),
    "MASVS-PLATFORM-3": dict(
        items=["T-911", "T-935"],
        control="The app-switcher snapshot is covered (R4), capture is blocked or masked for sensitive values (R5), "
                "S3 masks by default (R6), and notifications show only localized fixed text chosen by kind, never job, "
                "company or email text (T-934, T-935).",
        evidence=["docs/design/T-911.md", "docs/design/T-934.md"]),
    # --- Code quality
    "MASVS-CODE-1": dict(
        items=["T-903"],
        control="Minimum OS is iOS 17.4 and Android 10 (MD-05), set in the app config and checked in CI.",
        evidence=["docs/plan/mobile/02_DECISIONS.md"]),
    "MASVS-CODE-2": dict(
        items=["T-914"],
        control="The API refuses builds below mobile.min_version per platform with a 426, failing closed; the app "
                "shows only an update page (T-914). No over-the-air JavaScript updates (MD-07).",
        evidence=["docs/plan/mobile/04_ROADMAP.md"]),
    "MASVS-CODE-3": dict(
        items=["T-903", "T-939"],
        control="Frozen lockfile, osv-scanner and dependency review as for the rest of the repo (T-003), native "
                "dependencies locked (T-939 D13), and the release blocked on a red scan.",
        evidence=["docs/design/T-939.md"]),
    "MASVS-CODE-4": dict(
        items=["T-904", "T-915"],
        control="Every API response is Zod-parsed by the shared client before use (T-904); link parameters are "
                "validated before navigation (T-915); the app renders no HTML or Markdown from data.",
        evidence=["docs/design/T-904.md"]),
    # --- Resilience
    "MASVS-RESILIENCE-1": dict(
        na="Out at launch (MD-11, T-911 section 3): root and jailbreak detection is bypassed by stock tooling and "
           "blocks legitimate users on custom ROMs. Our controls do not depend on platform integrity for other "
           "users: the API enforces every rule (TM-APP-09). App Attest and Play Integrity are later hardening."),
    "MASVS-RESILIENCE-2": dict(
        na="Out at launch (MD-11): a repackaged app gains nothing the API does not already refuse, because the app "
           "holds no secret and no rule (ADR-0029 point 6, TM-APP-09). Store signing and store distribution are the "
           "integrity controls (T-939)."),
    "MASVS-RESILIENCE-3": dict(
        na="Out at launch (MD-11): the app holds no secret, model, key or proprietary rule worth hiding; the release "
           "bundle is minified by the standard Metro and Hermes build only."),
    "MASVS-RESILIENCE-4": dict(
        na="Out at launch (MD-11): anti-debugging protects nothing the API does not enforce, for the same reasons as "
           "MASVS-RESILIENCE-2."),
    # --- Privacy
    "MASVS-PRIVACY-1": dict(
        items=["T-928", "T-935", "T-942"],
        control="The only runtime permissions are the microphone, asked when practice starts (T-928), and "
                "notifications, asked after the user opts in (T-935). Every manifest permission has a reason and a "
                "screen that uses it (T-942 test). No location, contacts, photos or tracking.",
        evidence=["docs/design/T-928.md"]),
    "MASVS-PRIVACY-2": dict(
        items=["T-936", "T-934"],
        control="No advertising id, analytics, attribution or crash SDK (MD-09). Client events carry no user link "
                "(T-936 D2). Push goes directly to APNs and FCM with no text and no relay.",
        evidence=["docs/design/T-936.md", "docs/adr/0030-mobile-app-react-native-expo.md"]),
    "MASVS-PRIVACY-3": dict(
        items=["T-924", "T-942"],
        control="The AI data-use consent screen comes before any data goes to a model provider (T-924). Apple privacy "
                "labels and Google data safety answers are generated from the classification register and fail "
                "when stale (T-942). The privacy policy covers the app (docs/legal/privacy-policy.md).",
        evidence=["docs/design/T-924.md", "docs/legal/privacy-policy.md"]),
    "MASVS-PRIVACY-4": dict(
        items=["T-932", "T-931", "T-924"],
        control="Export and delete my data from the phone (T-932), revoke this or any other device (T-931), and "
                "withdraw AI consent (T-924), each the same API route as web.",
        evidence=["docs/design/T-924.md"]),
}
