"""Launch security and compliance gate (T-510, docs/design/T-510.md). Standard library only.

Usage:
  python3 docs/security/tools/launch_gate.py            write launch-gate.md and launch-gate.json
  python3 docs/security/tools/launch_gate.py --verify   CI: register well formed, outputs fresh (exit 1 if not)
  python3 docs/security/tools/launch_gate.py --decide   deploy: evaluate at today's date, print
                                                         PUBLIC_SIGNUP=true|false (always exit 0)

A red gate is normal before launch and never fails CI; a malformed register does.
"""
import datetime as dt
import json
import pathlib
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402

GATE_IDS = [f"G{i}" for i in range(1, 13)]
GATE_TITLES = {
    "G1": "ASVS L1 + L2 verified",
    "G2": "Provider assurance reports filed",
    "G3": "External penetration test",
    "G4": "Legal review by counsel",
    "G5": "Subprocessor list published",
    "G6": "Incident response runbook and tabletop",
    "G7": "Restore drill under RTO and RPO",
    "G8": "Threat model and abuse cases re-reviewed",
    "G9": "ATS and aggregator terms reviewed",
    "G10": "Google CASA approval (blocks offering Gmail, not the launch)",
    "G11": "DEK unwrap isolated to a privacy worker role",
    "G12": "Review carry-overs closed",
}
EVIDENCE_KINDS = {"test", "policy", "ci", "doc", "provider", "manual", "exception"}
MANUAL_MAX_AGE_DAYS = 90
EXCEPTION_MAX_DAYS = 180
PROVIDER_MAX_AGE_DAYS = 365
DRILL_MAX_AGE_DAYS = 30
TABLETOP_MAX_AGE_DAYS = 90
SEVERITIES = ("critical", "high", "medium", "low", "info")
# G8 dueOn: an ISO date, or one of these milestones (watchdog on #410: every row above Low needs
# an owner and a dueOn, and a milestone pinned to a checklist is fine).
DUE_MILESTONES = (
    "first-staging-deploy",  # docs/runbooks/infra.md
    "first-store-release",  # docs/runbooks/extension-release.md
    "first-prod-deploy",  # docs/runbooks/deploy.md
    "gmail-ga",  # leaving the Google unverified-app cap (docs/security/casa/README.md)
    "auto-lane-on",  # before any user's Auto lane can turn on (T-409)
    "public-beta",  # the T-510 launch gate itself
)
IR_SECTIONS = ("Severity", "Roles", "First hour", "Containment", "Evidence", "Notification", "Post-incident")
G11_TEST = "G11: the general workers role holds no data key statement"

# T-940 (watchdog review of #572): G8 leaves out threats owned only by mobile items (T-943 re-reviews them), but
# only while mobile pairing is provably off in every deployed environment. The API half of pairing is merged
# (T-901), so the API must default MOBILE_REDIRECT_URIS to empty and nothing that configures a deployed service
# (infra, deploy workflows) may set it. Any of these failing ends the carve-out and G8 counts every row.
MOBILE_PAIRING_DEFAULTS = {
    "apps/api/src/config.ts": "MOBILE_REDIRECT_URIS: optional(MobileRedirectUris),",
    "apps/api/src/compose.ts": "mobileRedirectUris: cfg.MOBILE_REDIRECT_URIS ?? [],",
}
MOBILE_PAIRING_SCAN = ("infra", ".github/workflows")
MOBILE_PAIRING_SKIP = {"node_modules", "cdk.out", "test"}
MOBILE_PAIRING_SUFFIXES = {".ts", ".js", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".env"}
# T-902: infra may forward the `<env>MobileRedirectUris` context value, and nothing else, to the API and web
# (prod boot needs an explicit choice). Pairing stays provably off while no context source gives that value
# anything but `none`: the lookup in infra/src/config.ts is the only other line allowed to name it.
MOBILE_PAIRING_PASSTHROUGH = re.compile(r"^\s*:\s*\{\s*MOBILE_REDIRECT_URIS:\s*services\.mobileRedirectUris\s*\}\),?\s*$")
# T-892: the deploy workflow states the value for every environment; only the literal `none` is off.
MOBILE_PAIRING_OFF_ENV = re.compile(r"^\s*CDK_(DEV|STAGING|PROD)_MOBILE_REDIRECT_URIS:\s*none\s*$")
MOBILE_CONTEXT_LOOKUP = "lookup(`${name}MobileRedirectUris`)"
MOBILE_CONTEXT_OFF = re.compile(r"MobileRedirectUris[\"']?\s*[:=]\s*[\"']?none[\"']?(\s|,|$)")


def mobile_pairing_line(rel, line):
    """Why one line of infra or a deploy workflow may turn mobile pairing on, or None."""
    if ("MOBILE_REDIRECT_URIS" in line and not MOBILE_PAIRING_PASSTHROUGH.match(line)
            and not MOBILE_PAIRING_OFF_ENV.match(line)):
        return f"{rel} sets MOBILE_REDIRECT_URIS for a deployed service"
    if "MobileRedirectUris" in line and MOBILE_CONTEXT_LOOKUP not in line and not MOBILE_CONTEXT_OFF.search(line):
        return f"{rel} gives the MobileRedirectUris context a value other than none"
    return None


def mobile_pairing_on(ctx):
    """Reasons mobile pairing may be on in a deployed environment; empty means provably off."""
    out = []
    for rel, line in MOBILE_PAIRING_DEFAULTS.items():
        t = ctx.text(rel)
        if t is None or line not in t:
            out.append(f"{rel} no longer has `{line}` (MOBILE_REDIRECT_URIS must default to empty)")
    for top in MOBILE_PAIRING_SCAN:
        base = ctx.root / top
        for f in sorted(base.rglob("*")) if base.is_dir() else []:
            rel = f.relative_to(ctx.root)
            if not f.is_file() or f.suffix not in MOBILE_PAIRING_SUFFIXES or MOBILE_PAIRING_SKIP & set(rel.parts):
                continue
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                why = mobile_pairing_line(rel.as_posix(), line)
                if why is not None and why not in out:
                    out.append(why)
    return out
# T-702 (CO-10): the deployed services keep the two worker roles apart.
G11_SERVICES_TEST = (
    "G11: the privacy service runs as PrivacyWorkersTaskRole with WORKER_ROLE=privacy "
    "and the general service sets WORKER_ROLE=general"
)
OUT_MD = secdocs.SEC / "launch-gate.md"
OUT_JSON = secdocs.SEC / "launch-gate.json"


def day(s):
    return dt.date.fromisoformat(s)


def due_ok(due):
    """A dueOn is a known milestone or an ISO date."""
    if due in DUE_MILESTONES:
        return True
    try:
        day(due)
    except (ValueError, TypeError):
        return False
    return True


class Ctx:
    """Repository lookups, cached; tests pass a temporary root."""

    def __init__(self, root):
        self.root = pathlib.Path(root)
        self._text = {}
        self._jobs = None

    def text(self, rel):
        if rel not in self._text:
            p = self.root / rel
            self._text[rel] = p.read_text(encoding="utf-8") if p.is_file() else None
        return self._text[rel]

    def jobs(self):
        if self._jobs is None:
            self._jobs = set()
            wf = self.root / ".github" / "workflows"
            for f in sorted(wf.glob("*.yml")) if wf.is_dir() else []:
                in_jobs = False
                for line in f.read_text(encoding="utf-8").splitlines():
                    if re.match(r"^jobs:\s*$", line):
                        in_jobs = True
                        continue
                    if in_jobs and re.match(r"^\S", line):
                        in_jobs = False
                    m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line) if in_jobs else None
                    if m:
                        self._jobs.add(m.group(1))
        return self._jobs

    def required_terms(self):
        """Every discovery source and apply adapter in the code needs a terms row (G9)."""
        keys = set()
        ats = self.root / "packages/sources/src/ats"
        helpers = {"common", "html", "form-schema", "index", "reading-notes", "rss"}
        for f in sorted(ats.glob("*.ts")) if ats.is_dir() else []:
            if f.stem not in helpers and not f.stem.endswith(".test"):
                keys.add(f"board:{f.stem}")
        agg = self.root / "packages/sources/src/aggregators"
        for f in sorted(agg.glob("*.ts")) if agg.is_dir() else []:
            for k in re.findall(r"_SOURCE_KEY = '([a-z0-9_]+)'", f.read_text(encoding="utf-8")):
                keys.add(f"aggregator:{k}")
        if (self.root / "packages/sources/src/registry").is_dir():
            keys.add("crawler:career_pages")
        adapters = self.root / "packages/ats-adapters/src"
        for d in sorted(adapters.iterdir()) if adapters.is_dir() else []:
            if d.is_dir() and not d.name.startswith(("_", ".")):
                keys.add(f"apply:{d.name}")
        return sorted(keys)


# ------------------------------------------------------------------------------- validation
def shape_errors(reg, mapped, na, threat_ids):
    """Malformed register rows. These fail CI; an incomplete but well-formed register does not."""
    e = []
    for f in ("AS_OF",):
        try:
            day(getattr(reg, f))
        except (ValueError, TypeError, AttributeError):
            e.append(f"{f} must be an ISO date")
    for rid, items in reg.EVIDENCE.items():
        if rid in na:
            e.append(f"EVIDENCE {rid}: requirement is N/A in asvs_map.py")
        elif rid not in mapped:
            e.append(f"EVIDENCE {rid}: not an ASVS L1/L2 requirement")
        if not isinstance(items, list) or not items:
            e.append(f"EVIDENCE {rid}: needs a non-empty list")
            continue
        for ev in items:
            k = ev.get("kind")
            if k not in EVIDENCE_KINDS:
                e.append(f"EVIDENCE {rid}: unknown kind {k!r}")
            need = {"test": ("path", "name"), "policy": ("path", "name"), "ci": ("job",),
                    "doc": ("path", "heading"), "provider": ("provider",),
                    "manual": ("verifier", "on", "method", "result"), "exception": ("id",)}.get(k, ())
            for n in need:
                if not ev.get(n):
                    e.append(f"EVIDENCE {rid}: {k} needs {n}")
            if k == "provider" and ev.get("provider") not in reg.PROVIDERS:
                e.append(f"EVIDENCE {rid}: unknown provider {ev.get('provider')}")
    ids = set()
    for x in reg.EXCEPTIONS:
        for n in ("id", "scope", "reason", "compensatingControl", "risk", "signedBy", "signedOn", "expiresOn",
                  "trackingItem", "approvalLink"):
            if not x.get(n):
                e.append(f"EXCEPTION {x.get('id')}: missing {n}")
        if x.get("id") in ids:
            e.append(f"EXCEPTION {x.get('id')}: duplicate id")
        ids.add(x.get("id"))
    for f in reg.FINDINGS:
        if f.get("severity") not in SEVERITIES:
            e.append(f"FINDING {f.get('id')}: bad severity")
        if f.get("status") not in ("open", "fixed", "accepted"):
            e.append(f"FINDING {f.get('id')}: bad status")
    for c in reg.CARRYOVERS:
        if c.get("status") not in ("open", "done", "superseded"):
            e.append(f"CARRYOVER {c.get('id')}: bad status")
        if c.get("status") == "superseded" and c.get("by") not in GATE_IDS and not any(
                o["id"] == c.get("by") for o in reg.CARRYOVERS):
            e.append(f"CARRYOVER {c.get('id')}: superseded needs 'by' (a gate or carry-over id)")
        if not c.get("summary"):
            e.append(f"CARRYOVER {c.get('id')}: missing summary")
        if c.get("dueOn") is not None and not due_ok(c["dueOn"]):
            e.append(f"CARRYOVER {c.get('id')}: dueOn must be an ISO date or one of {', '.join(DUE_MILESTONES)}")
    for tid, row in reg.THREAT_REVIEW.items():
        if tid not in threat_ids:
            e.append(f"THREAT_REVIEW {tid}: unknown threat or abuse case")
        if row.get("residual") not in ("Low", "Medium", "High"):
            e.append(f"THREAT_REVIEW {tid}: residual must be Low, Medium or High")
        if row.get("reviewedOn") and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(row["reviewedOn"])):
            e.append(f"THREAT_REVIEW {tid}: reviewedOn must be YYYY-MM-DD")
        if row.get("dueOn") is not None and not due_ok(row["dueOn"]):
            e.append(f"THREAT_REVIEW {tid}: dueOn must be an ISO date or one of {', '.join(DUE_MILESTONES)}")
    return e


# G8 evidence is prose, but a repo path followed by quoted test titles is a citation the gate can check,
# the same way G1 checks a test row: the file must exist and hold the title. " ... " inside a title
# elides words; the pieces must appear in order.
CITE_RE = re.compile(r"((?:apps|packages|infra|tools|docs|scripts)/[\w.@\[\]/-]+\.[a-z]+)((?:\s*(?:,|and)?\s*'[^']+')+)")
TITLE_RE = re.compile(r"'([^']+)'")


def cite_problems(text_of, evidence):
    """Unresolved `path 'title'` citations in G8 evidence strings."""
    out = []
    for ev in evidence:
        for m in CITE_RE.finditer(ev):
            path, text = m.group(1), text_of(m.group(1))
            for title in TITLE_RE.findall(m.group(2)):
                if text is None:
                    out.append(f"{path} not found")
                    break
                at = 0
                for piece in title.split(" ... "):
                    at = text.find(piece, at)
                    if at < 0:
                        out.append(f"{path} has no test '{title}'")
                        break
                    at += len(piece)
    return out


def exception_problem(x, as_of):
    """None when the exception is valid on as_of, else why not."""
    if x.get("signedBy") != "cole":
        return "not signed by cole"
    if x.get("risk") not in ("low", "medium"):
        return "risk must be low or medium"
    try:
        signed, expires = day(x["signedOn"]), day(x["expiresOn"])
    except (KeyError, ValueError, TypeError):
        return "bad dates"
    if (expires - signed).days > EXCEPTION_MAX_DAYS:
        return f"longer than {EXCEPTION_MAX_DAYS} days"
    if expires < as_of:
        return "expired"
    return None


# ------------------------------------------------------------------------------- evaluation
REPO_KINDS = ("test", "policy", "doc", "ci")
_CALL = re.compile(r"\b(?:it|test|describe)((?:\.\w+)*)\(")
_STRING = re.compile(r"""(['"`])((?:\\.|(?!\1)[^\\])*)\1""")


def _skip_call(text, i):
    """Index just past the parenthesised group whose "(" is at text[i - 1]; strings may hold parens."""
    depth = 1
    while i < len(text) and depth:
        c = text[i]
        if c in "'\"`":
            m = _STRING.match(text, i)
            i = m.end() if m else i + 1
            continue
        depth += {"(": 1, ")": -1}.get(c, 0)
        i += 1
    return i


def test_titles(text):
    """Every it/test/describe title in a test file, also it.each(...)('title') with nested calls."""
    out = []
    for m in _CALL.finditer(text):
        i = m.end()
        if ".each" in m.group(1):
            i = _skip_call(text, i)
            if not text.startswith("(", i):
                continue
            i += 1
        while i < len(text) and text[i].isspace():
            i += 1
        t = _STRING.match(text, i)
        if t:
            out.append(t.group(2).replace("\\'", "'"))
    return out


def evaluate(reg, ctx, as_of, reqs=None, na=None, threat_ids=None, mapped=None, owners=None, mobile_rows=None):
    """Returns {gate: {"ok", "excepted", "blocking": [...], "detail"}}."""
    exc = {x["id"]: x for x in reg.EXCEPTIONS}
    valid_exc = {i for i, x in exc.items() if exception_problem(x, as_of) is None}
    gate_exc = {x["scope"] for x in reg.EXCEPTIONS if x["id"] in valid_exc and x["scope"] in GATE_IDS}
    r = {}

    def gate(g, blocking, detail=""):
        excepted = bool(blocking) and g in gate_exc
        r[g] = {"ok": not blocking or excepted, "excepted": excepted, "blocking": blocking, "detail": detail}

    def provider_ok(name):
        p = reg.PROVIDERS.get(name)
        if not p:
            return f"{name}: report not filed"
        try:
            if (as_of - day(p["periodEnd"])).days > PROVIDER_MAX_AGE_DAYS:
                return f"{name}: report period older than 12 months"
        except (KeyError, ValueError, TypeError):
            return f"{name}: bad periodEnd"
        if not p.get("objectKey") or not p.get("filedOn"):
            return f"{name}: objectKey and filedOn required"
        return None

    def evidence_ok(ev):
        k = ev["kind"]
        if k in ("test", "policy"):
            # The name must be (part of) a test title in that file, not just any text in it.
            t = ctx.text(ev["path"])
            return t is not None and any(ev["name"] in title for title in test_titles(t))
        if k == "ci":
            return ev["job"] in ctx.jobs()
        if k == "doc":
            t = ctx.text(ev["path"])
            return t is not None and re.search(rf"^#+\s+{re.escape(ev['heading'])}\s*$", t, re.M) is not None
        if k == "provider":
            return provider_ok(ev["provider"]) is None
        if k == "manual":
            try:
                fresh = (as_of - day(ev["on"])).days <= MANUAL_MAX_AGE_DAYS
            except (ValueError, TypeError):
                return False
            return fresh and ev["result"] == "pass"
        if k == "exception":
            return ev["id"] in valid_exc
        return False

    # G1
    mapped = mapped or []
    pending, broken = [], []
    for rid in mapped:
        evs = reg.EVIDENCE.get(rid)
        if not evs:
            pending.append(rid)
        elif not any(evidence_ok(ev) for ev in evs) or not all(
            evidence_ok(ev) for ev in evs if ev["kind"] in REPO_KINDS
        ):
            # Every pointer into the repo must resolve: a stale one beside a good one means the register
            # drifted (a test renamed or a file split). Provider, manual and exception rows keep "any".
            broken.append(rid)
    g1 = []
    if pending:
        g1.append(f"{len(pending)} requirement(s) without evidence")
    if broken:
        g1.append(f"{len(broken)} requirement(s) whose evidence does not resolve: " + ", ".join(broken[:10]))
    if owners and (pending or broken):
        per = {}
        for rid in pending + broken:
            for item in owners.get(rid, ["?"]):
                per[item] = per.get(item, 0) + 1
        g1.append("still open by owning item: " + ", ".join(f"{i} {n}" for i, n in sorted(per.items())))
    gate("G1", g1, f"{len(mapped) - len(pending) - len(broken)}/{len(mapped)} mapped requirements evidenced; "
                   f"{len(na or [])} N/A")
    # G2
    gate("G2", [m for m in (provider_ok(n) for n in reg.PROVIDERS) if m])
    # G3
    g3 = []
    if not reg.PENTEST.get("reportFiledOn"):
        g3.append("pen-test report not filed")
    for f in reg.FINDINGS:
        sev, st = f["severity"], f["status"]
        if sev in ("critical", "high") and not (st == "fixed" and isinstance(f.get("fixPr"), int) and f.get("retestedOn")):
            g3.append(f"{f['id']} ({sev}): needs fixed, fixPr and retestedOn")
        if sev == "medium" and st != "fixed" and not any(
                x["scope"] == f["id"] and x["id"] in valid_exc for x in reg.EXCEPTIONS):
            g3.append(f"{f['id']} (medium): fix it or record an exception")
    gate("G3", g3)
    # G4
    g4 = []
    review = ctx.text("docs/legal/review.json")
    if review is None:
        g4.append("docs/legal/review.json missing")
    else:
        try:
            docs = json.loads(review).get("documents", {})
        except ValueError:
            docs = None
            g4.append("docs/legal/review.json is not valid JSON")
        for name in ("privacy-policy", "terms-of-service", "state-privacy-notices") if docs is not None else ():
            if not (docs.get(name) or {}).get("counselReviewedOn"):
                g4.append(f"{name}: not reviewed by counsel")
    gate("G4", g4)
    # G5
    gate("G5", [] if ctx.text("docs/legal/subprocessors.md") else ["docs/legal/subprocessors.md missing"])
    # G6
    g6 = []
    ir = ctx.text("docs/runbooks/incident-response.md")
    if ir is None:
        g6.append("docs/runbooks/incident-response.md missing")
    else:
        for s in IR_SECTIONS:
            if not re.search(rf"^##\s+.*{re.escape(s)}", ir, re.M | re.I):
                g6.append(f"incident response runbook lacks a '{s}' section")
        # A control the runbook marks **gap** must be tracked by an open carry-over (G12), so a gap
        # can neither be forgotten nor outlive the carry-over that closed it.
        open_cos = {c["id"] for c in reg.CARRYOVERS if c.get("status") == "open"}
        for line in ir.splitlines():
            if "**gap**" not in line or line.startswith("Controls marked **gap**"):
                continue
            cited = set(re.findall(r"\bCO-\d+\b", line))
            if not cited & open_cos:
                g6.append("runbook marks a gap with no open carry-over: " + line.strip()[:80])
    if not reg.TABLETOP_ON:
        g6.append("tabletop not run")
    elif (as_of - day(reg.TABLETOP_ON)).days > TABLETOP_MAX_AGE_DAYS:
        g6.append("tabletop older than 90 days")
    gate("G6", g6)
    # G7
    g7 = []
    drills = sorted(reg.DRILLS, key=lambda d: d.get("on", ""))
    if not drills:
        g7.append("no restore drill recorded")
    else:
        d = drills[-1]
        if (as_of - day(d["on"])).days > DRILL_MAX_AGE_DAYS:
            g7.append("latest drill older than 30 days")
        if d.get("rtoMinutes") is None or d["rtoMinutes"] > reg.RTO_MINUTES:
            g7.append(f"RTO {d.get('rtoMinutes')} min over target {reg.RTO_MINUTES}")
        if d.get("rpoMinutes") is None or d["rpoMinutes"] > reg.RPO_MINUTES:
            g7.append(f"RPO {d.get('rpoMinutes')} min over target {reg.RPO_MINUTES}")
        if d.get("redeletedSecondRun") != 0:
            g7.append("second reapply-deletions run must report redeleted = 0")
        if d.get("ledgerSource") != "object_lock":
            g7.append("drill must re-apply deletions from the Object Lock ledger (ledgerSource = object_lock)")
        if d.get("env") != "staging":
            g7.append("drill must run in staging")
    gate("G7", g7)
    # G8
    g8 = []
    pairing_on = mobile_pairing_on(ctx) if mobile_rows else []
    exempt = set() if pairing_on else set(mobile_rows or ())
    missing = [t for t in sorted(threat_ids or []) if t not in reg.THREAT_REVIEW and t not in exempt]
    if missing:
        g8.append(f"{len(missing)} threat(s) or abuse case(s) not re-reviewed")
    for tid, row in sorted(reg.THREAT_REVIEW.items()):
        if not row.get("reviewedOn") or not row.get("reviewer"):
            g8.append(f"{tid}: reviewedOn and reviewer required")
        if row.get("residual") in ("Medium", "High") and not (row.get("owner") and row.get("dueOn")):
            g8.append(f"{tid}: {row['residual']} residual risk needs owner and dueOn")
        g8 += [f"{tid}: {p}" for p in cite_problems(ctx.text, row.get("evidence", []))]
    levels = [row.get("residual") for row in reg.THREAT_REVIEW.values()]
    g8_detail = (f"Residuals: {levels.count('High')} High, {levels.count('Medium')} Medium, "
                 f"{levels.count('Low')} Low. The 'each High has an owner and a date' condition holds "
                 "trivially while there are no High rows; every Medium is held to the same rule.")
    if exempt:
        g8_detail += (f" {len(exempt)} rows owned only by mobile items are left to the mobile launch gate (T-943) "
                      "while mobile pairing is off in every deployed environment. The carve-out ends, and G8 counts them, "
                      "as soon as infra or a deploy workflow sets MOBILE_REDIRECT_URIS or the API's empty default changes.")
    elif pairing_on:
        g8_detail += (f" Mobile pairing may be on ({pairing_on[0]}), so all {len(mobile_rows)} mobile-owned rows "
                      "count here.")
    gate("G8", g8, g8_detail)
    # G9
    g9 = []
    for key in ctx.required_terms():
        row = reg.TERMS.get(key)
        if not row or not row.get("reviewedOn"):
            g9.append(f"{key}: no terms review")
        elif row.get("decision") == "not_allowed" and not row.get("keptOffBy"):
            g9.append(f"{key}: not allowed, so it must stay off: record the flag in keptOffBy")
        elif row.get("decision") not in ("allowed", "allowed_with_conditions", "not_allowed"):
            g9.append(f"{key}: bad decision {row.get('decision')!r}")
    gate("G9", g9)
    # G10
    casa = ctx.text("docs/security/casa/status.json")
    st = json.loads(casa) if casa else {}
    # T-1018 (ADR-0043): Google's approval no longer blocks the launch. It blocks one thing: offering the Gmail
    # connection. With gmailOffered false the gate passes without a Letter of Validation; with it true (or not
    # stated) all three records must exist, the last being the answer to lawyer question 39 on Google's AI addendum.
    offered = st.get("gmailOffered")
    if offered is False:
        g10 = []
    else:
        g10 = ([] if offered is True else ["casa/status.json: gmailOffered not set (false keeps Gmail off)"]) + [
            f"casa/status.json: {k} not set" for k in ("letterOfValidationOn", "restrictedScopeApprovedOn",
                                                      "addendumAnswerRecordedOn") if not st.get(k)]
    gate("G10", g10)
    # G11
    pol = ctx.text("infra/test/policy.test.ts") or ""
    svc = ctx.text("infra/test/services.test.ts") or ""
    gate("G11", ([] if G11_TEST in pol else [f"infra policy test '{G11_TEST}' not present (design 7a)"])
         + ([] if G11_SERVICES_TEST in svc else [f"infra services test '{G11_SERVICES_TEST}' not present (CO-10)"]))
    # G12
    gate("G12", [f"{c['id']}: {c['summary']}" for c in reg.CARRYOVERS if c["status"] == "open"])
    for x in reg.EXCEPTIONS:
        p = exception_problem(x, as_of)
        if p:
            r.setdefault("exceptions", []).append(f"{x['id']}: {p}")
    return r


def _load_all():
    d = secdocs.load()
    reg = secdocs._load(secdocs.REG / "launch_gate.py", "sec_launch_gate")
    reqs = secdocs.asvs_requirements()
    mapped, na, owners = [], [], {}
    for q in reqs:
        items, _text, is_na = secdocs.resolve_asvs(d["asvs"], q)
        (na if is_na else mapped).append(q["req_id"])
        if not is_na:
            owners[q["req_id"]] = items
    thr = d["thr"]
    threat_ids = {t[0] for t in thr.THREATS} | {a[0] for a in thr.ABUSE}
    return reg, mapped, na, threat_ids, owners, secdocs.mobile_gated(thr, d["mobile"])


def report(reg, result, as_of):
    go = all(result[g]["ok"] for g in GATE_IDS) and not result.get("exceptions")
    blocking = [f"{g}: {b}" for g in GATE_IDS for b in result[g]["blocking"] if not result[g]["excepted"]]
    blocking += [f"exception {e}" for e in result.get("exceptions", [])]
    data = {"go": go, "asOf": as_of.isoformat(), "rtoMinutes": reg.RTO_MINUTES, "rpoMinutes": reg.RPO_MINUTES,
            "gates": {g: {"title": GATE_TITLES[g], "ok": result[g]["ok"], "excepted": result[g]["excepted"],
                          "blocking": len(result[g]["blocking"])} for g in GATE_IDS},
            "blocking": blocking}
    o = ["# Launch gate (T-510)", "",
         "Generated from `register/launch_gate.py` by `tools/launch_gate.py`; edit the register, not this file. "
         "Design: docs/design/T-510.md. A red gate keeps public sign-up invite-only; it never blocks deploys.", "",
         f"**Decision as of {as_of.isoformat()}: {'GO' if go else 'NO-GO'}**", "",
         "| Gate | Condition | State | Open |", "|---|---|---|---|"]
    for g in GATE_IDS:
        res = result[g]
        state = "excepted" if res["excepted"] else ("pass" if res["ok"] else "blocking")
        o.append(f"| {g} | {GATE_TITLES[g]} | {state} | {len(res['blocking'])} |")
    o += ["", "## Open items", ""]
    for g in GATE_IDS:
        res = result[g]
        if res["detail"] or res["blocking"]:
            o.append(f"### {g} {GATE_TITLES[g]}")
            o.append("")
            if res["detail"]:
                o.append(f"- {res['detail']}")
            o += [f"- {secdocs._cell(b)}" for b in res["blocking"][:60]]
            if len(res["blocking"]) > 60:
                o.append(f"- … and {len(res['blocking']) - 60} more")
            o.append("")
    if result.get("exceptions"):
        o += ["## Invalid exceptions", ""] + [f"- {e}" for e in result["exceptions"]] + [""]
    return "\n".join(o).rstrip() + "\n", json.dumps(data, indent=2, sort_keys=True) + "\n"


def main(argv):
    reg, mapped, na, threat_ids, owners, mobile_rows = _load_all()
    ctx = Ctx(secdocs.REPO)
    shape = shape_errors(reg, set(mapped), set(na), threat_ids)
    if "--decide" in argv:
        as_of = dt.date.today()
    else:
        as_of = day(reg.AS_OF) if not shape else dt.date.today()
    # G8 leaves rows owned only by mobile items to T-943 while mobile pairing is off (mobile_pairing_on).
    result = evaluate(reg, ctx, as_of, na=na, threat_ids=threat_ids, mapped=mapped, owners=owners,
                      mobile_rows=mobile_rows)
    md, js = report(reg, result, as_of)
    if "--decide" in argv:
        go = not shape and json.loads(js)["go"]
        print(f"PUBLIC_SIGNUP={'true' if go else 'false'}")
        for b in json.loads(js)["blocking"][:20] + [f"register: {s}" for s in shape]:
            print(f"  blocking: {b}", file=sys.stderr)
        return 0
    if "--verify" in argv:
        errs = list(shape)
        for path, text in ((OUT_MD, md), (OUT_JSON, js)):
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                errs.append(f"{path.relative_to(secdocs.REPO)} is stale; run docs/security/tools/launch_gate.py")
        if errs:
            print("\n".join("FAIL " + e for e in errs))
            return 1
        print(f"OK: launch gate register well formed; decision as of {as_of}: {'GO' if json.loads(js)['go'] else 'NO-GO'}")
        return 0
    if shape:
        print("\n".join("FAIL " + e for e in shape))
        return 1
    OUT_MD.write_text(md, encoding="utf-8")
    OUT_JSON.write_text(js, encoding="utf-8")
    print("wrote", OUT_MD.relative_to(secdocs.REPO), "and", OUT_JSON.relative_to(secdocs.REPO))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
