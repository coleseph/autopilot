"""G8 review of the mobile app threats (threats.py "App") that T-901 built controls for (2026-12-24).

The other mobile rows stay exempt from G8 until mobile pairing is on (launch_gate.mobile_pairing_on).
"""

REVIEW = {
    "TM-APP-04": {
        "reviewedOn": "2026-12-24", "reviewer": "O2 (T-901; signed by the watchdog on the PR)", "residual": "Low",
        "evidence": [
            "T-901 T2b, #534: apps/api/test/auth/mobile.test.ts 'a stolen refresh token with no "
            "proof, or a proof from another key, is refused and the token survives'; 'refuses the "
            "wrong htm or htu, an iat 61 s off either way, and a header naming a key'; 'a replayed "
            "proof jti is refused and audited, and the token survives'; 'a proof from the device key "
            "rotates; a late reuse of the old token revokes the family'",
            "Revoke: apps/api/test/auth/mobile.test.ts 'a revoke that only reaches the store stops "
            "the token within 30 s (the active cache)'; 'the pairings floor stops mobile tokens "
            "issued before it'",
            "Residual: hardware-backed storage and the key's non-exportability are app requirements "
            "(T-910, T-911); malware on the unlocked phone can use the key in place.",
        ],
    },
    "TM-APP-12": {
        "reviewedOn": "2026-12-24", "reviewer": "O2 (T-901; signed by the watchdog on the PR)", "residual": "Low",
        "evidence": [
            "Pairing freshness and link allowlist, #534: apps/api/test/auth/mobile.test.ts 'needs a "
            "sign-in no older than 300 s: 299 s passes, 301 s is told to re-authenticate'; 'refuses "
            "a redirect that is not an exact configured app link'; 'with no configured app links, "
            "mobile pairing is off'",
            "Step-up still applies, #574: apps/api/test/auth/mobile-step-up.test.ts 'a grant works "
            "only for the pairing that asked for it'; 'a grant expires 5 minutes after the browser "
            "step-up: 299 s passes, 301 s does not'; 'a web user other than the ticket owner gets no "
            "code, and the ticket is spent'",
            "Detection and recovery, #581: apps/api/test/auth/mobile-devices.test.ts 'every phone "
            "pairing queues one notice; an extension pairing queues none' (the new-device notice, in "
            "the pairing's own transaction); 'lists a phone as kind phone beside the extension'; 'a "
            "web revoke of a phone is denied and audited as a phone, and the token stops at once'; "
            "'revoking another device needs a step-up grant, and is then audited as that device'",
        ],
    },
}
