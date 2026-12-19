#!/usr/bin/env bash
# Installs CI tool binaries by pinned version with sha256 verification. Usage: install-tools.sh <dest-dir> <tool>...
# Tools: gitleaks osv-scanner syft actionlint semgrep zizmor
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=versions.env
. "$here/versions.env"
dest="$1"; shift
mkdir -p "$dest"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fetch() { # url sha256 outfile
  curl --fail --silent --show-error --location --retry 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum --check --status || { echo "checksum mismatch for $1" >&2; exit 1; }
}

for tool in "$@"; do
  case "$tool" in
    gitleaks)
      fetch "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" "$GITLEAKS_SHA256" "$tmp/gl.tgz"
      tar -xzf "$tmp/gl.tgz" -C "$dest" gitleaks ;;
    osv-scanner)
      fetch "https://github.com/google/osv-scanner/releases/download/v${OSV_SCANNER_VERSION}/osv-scanner_linux_amd64" "$OSV_SCANNER_SHA256" "$dest/osv-scanner"
      chmod +x "$dest/osv-scanner" ;;
    syft)
      fetch "https://github.com/anchore/syft/releases/download/v${SYFT_VERSION}/syft_${SYFT_VERSION}_linux_amd64.tar.gz" "$SYFT_SHA256" "$tmp/syft.tgz"
      tar -xzf "$tmp/syft.tgz" -C "$dest" syft ;;
    actionlint)
      fetch "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" "$ACTIONLINT_SHA256" "$tmp/al.tgz"
      tar -xzf "$tmp/al.tgz" -C "$dest" actionlint ;;
    semgrep) python3 -m pip install --quiet "semgrep==${SEMGREP_VERSION}" ;;
    zizmor) python3 -m pip install --quiet "zizmor==${ZIZMOR_VERSION}" ;;
    *) echo "unknown tool: $tool" >&2; exit 2 ;;
  esac
done
