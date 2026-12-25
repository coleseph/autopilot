#!/usr/bin/env bash
# T-939 runbook, rotation: reads a PEM certificate (the public half of the Apple distribution
# certificate, kept as a repository variable) and says whether it expires within N days.
# No secret is involved. Exit 0 = fine, 10 = expires within N days (or already expired),
# 1 = no usable certificate.
#   mobile-cert-expiry.sh <days>      (PEM on stdin)
set -uo pipefail
days="${1:?usage: mobile-cert-expiry.sh <days> < cert.pem}"
[[ "$days" =~ ^[1-9][0-9]{0,2}$ ]] || { echo "mobile-cert-expiry: days must be 1 to 999" >&2; exit 1; }
pem=$(cat)
[ -n "$pem" ] || { echo "mobile-cert-expiry: no certificate given" >&2; exit 1; }
end=$(printf '%s\n' "$pem" | openssl x509 -noout -enddate 2>/dev/null | sed 's/^notAfter=//') ||
  { echo "mobile-cert-expiry: not a PEM certificate" >&2; exit 1; }
[ -n "$end" ] || { echo "mobile-cert-expiry: not a PEM certificate" >&2; exit 1; }
subject=$(printf '%s\n' "$pem" | openssl x509 -noout -subject -nameopt RFC2253 | sed 's/^subject=//')
if printf '%s\n' "$pem" | openssl x509 -noout -checkend $((days * 86400)) >/dev/null; then
  echo "ok: $subject expires $end"
  exit 0
fi
echo "expiring: $subject expires $end, within $days days"
exit 10
