#!/usr/bin/env python3
"""Makes the generated Android release build unsigned (T-939 design D4).

`expo prebuild` writes app/build.gradle with the release build type signed by the debug key. The
release workflow builds unsigned and signs later, in a job that holds the upload key and runs no
project code. This removes the one `signingConfig` line inside `buildTypes { release { ... } }` and
fails when that line is not there exactly once, so a template change cannot slip a signed build
through.

  python3 tools/ci/mobile-unsigned-release.py apps/mobile/android/app/build.gradle
"""
import re
import sys

RELEASE = re.compile(r"(\n\s*release\s*\{)(?P<body>.*?)(\n\s*\})", re.S)
SIGNING = re.compile(r"\n\s*signingConfig\s+signingConfigs\.\w+[^\n]*")


def unsign(text: str) -> str:
    blocks = list(RELEASE.finditer(text))
    if len(blocks) != 1:
        raise ValueError(f"expected one release build type, found {len(blocks)}")
    m = blocks[0]
    body = m.group("body")
    if len(SIGNING.findall(body)) != 1:
        raise ValueError("expected exactly one signingConfig line in the release build type")
    new_body = SIGNING.sub("\n            // T-939: unsigned here; signed in the sign job", body)
    return text[: m.start("body")] + new_body + text[m.end("body") :]


def main(path: str) -> int:
    with open(path, encoding="utf-8") as f:
        text = f.read()
    try:
        out = unsign(text)
    except ValueError as e:
        print(f"mobile-unsigned-release: {path}: {e}", file=sys.stderr)
        return 1
    with open(path, "w", encoding="utf-8") as f:
        f.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]) if len(sys.argv) == 2 else 2)
