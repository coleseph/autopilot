"""Coverage and consistency checks for the security register (T-005).

Usage: python3 docs/security/tools/check.py   (exit 1 on any failure)
Checks T-005's acceptance criteria mechanically:
  1. every planned table column has a class, and flags are consistent with the class
  2. every ASVS 5.0 L1/L2 requirement maps to an existing item or is N/A with a reason
  3. every threat and abuse case has a control and at least one existing owning item
  4. every OWASP MASVS v2 control maps to an existing item with a control, or is N/A with a reason (T-940)
Items come from both plans: docs/plan/tools/items.py and docs/plan/mobile/tools/items_mobile.py.
plus: every table in docs/plan/04_ARCHITECTURE.md section 3 is in the register, security
acceptance criteria name existing items, and the generated markdown is up to date.
"""
import hashlib
import pathlib
import re
import sys
sys.dont_write_bytecode = True

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402

ASVS_SHA256 = "98c8fe911b9edb403af8ee05d3ce8201ecac2659e313b053890a62847cdcf680"
MASVS_SHA256 = "93f3186600630f3f4cc270c0cc62f89c4b5e9cc2bb29a96773dfc4c2a04e1bec"
errors = []


def err(msg):
    errors.append(msg)


d = secdocs.load()
items = d["items"]

# 1. classification
names = set()
for t in d["cls"].T:
    if t["name"] in names:
        err(f"duplicate table {t['name']}")
    names.add(t["name"])
    if t["item"] not in items:
        err(f"{t['name']}: owning item {t['item']} not in roadmap")
    if t["owner"] not in ("user", "global", "system"):
        err(f"{t['name']}: bad owner {t['owner']}")
    if not t["retention"]:
        err(f"{t['name']}: no retention rule")
    cols = [c["name"] for c in t["cols"]]
    if len(cols) != len(set(cols)):
        err(f"{t['name']}: duplicate column")
    if t["owner"] == "user":
        if not t["rls"]:
            err(f"{t['name']}: user-owned table without RLS")
        if "user_id" not in cols and t["name"] != "users":
            err(f"{t['name']}: user-owned table without user_id")
    for c in t["cols"]:
        where = f"{t['name']}.{c['name']}"
        if c["cls"] not in secdocs.CLASSES:
            err(f"{where}: class {c['cls']!r} not in S0..S3")
        if set(c["flags"]) - secdocs.FLAGS:
            err(f"{where}: unknown flag in {c['flags']!r}")
        if c["cls"] == "S3" and not ({"E", "P"} & set(c["flags"]) and ("N" in c["flags"] or "P" in c["flags"])):
            err(f"{where}: S3 column must be E+N (or a P pointer to a DEK-encrypted object)")
        if "E" in c["flags"] and not c["name"].startswith("enc_"):
            err(f"{where}: E-flagged column must be named enc_*")
        if "K" in c["flags"] and c["cls"] not in ("S2", "S3"):
            err(f"{where}: K-flagged column must be S2 or S3")
        if "F" in c["flags"] and c["cls"] not in ("S1", "S2"):
            err(f"{where}: F (free text) applies only to S1/S2 columns")


def analytics_readable(c):
    """The analytics role may read only S0/S1 columns that are not encrypted, hashed or free text."""
    return c["cls"] in ("S0", "S1") and not (set(c["flags"]) & set("EKHF"))


# Analytics grants in the database migrations must stay within the register's rules (T-101).
by_name = {t["name"]: t for t in d["cls"].T}
for sql_path in sorted((secdocs.REPO / "packages/db/migrations").glob("*.sql")):
    sql_text = sql_path.read_text(encoding="utf-8")
    rel = sql_path.relative_to(secdocs.REPO)
    for m in re.finditer(r'GRANT\s+([^;]*?)\s+ON\s+(?:TABLE\s+)?"?(\w+)"?\s+TO\s+([^;]*autopilot_analytics[^;]*);', sql_text, re.I):
        privs, tname = m.group(1), m.group(2)
        t = by_name.get(tname)
        if t is None or not t["analytics"]:
            err(f"{rel}: analytics granted on {tname}, which is excluded from analytics")
            continue
        cm = re.fullmatch(r"SELECT\s*\((.*)\)", privs.strip(), re.S | re.I)
        if cm is None:
            err(f"{rel}: analytics grant on {tname} must be column-level SELECT, got {privs.strip()!r}")
            continue
        cols = {c["name"]: c for c in t["cols"]}
        for col in (x.strip().strip('"') for x in cm.group(1).split(",")):
            if col not in cols:
                err(f"{rel}: analytics grant on unknown column {tname}.{col}")
            elif not analytics_readable(cols[col]):
                err(f"{rel}: analytics may not read {tname}.{col} ({cols[col]['cls']} {cols[col]['flags']})")

arch = (secdocs.REPO / "docs/plan/04_ARCHITECTURE.md").read_text(encoding="utf-8")
sec3 = arch.split("## 3. Data model", 1)[1].split("\n## ", 1)[0]
for row in sec3.splitlines():
    if row.startswith("| ") and not row.startswith("| Domain") and not row.startswith("|---"):
        cell = row.split("|")[2]
        for tok in re.findall(r"`([a-z_]+)`", cell):
            if tok in ("enc_value",):
                continue
            if tok not in names and not any(tok == c["name"] for t in d["cls"].T for c in t["cols"]):
                err(f"doc 04 section 3 table `{tok}` missing from the classification register")

# 2. ASVS
raw = secdocs.ASVS_CSV.read_bytes()
if hashlib.sha256(raw).hexdigest() != ASVS_SHA256:
    err("asvs-5.0.0-en.csv changed; it must stay the official 5.0.0 release")
reqs = secdocs.asvs_requirements()
if len(reqs) != 253:
    err(f"expected 253 L1+L2 requirements, found {len(reqs)}")
for r in reqs:
    its, text, na = secdocs.resolve_asvs(d["asvs"], r)
    if its is None:
        err(f"ASVS {r['req_id']}: not mapped and not N/A")
        continue
    if not text:
        err(f"ASVS {r['req_id']}: no control text or N/A reason")
    for i in its:
        if i not in items:
            err(f"ASVS {r['req_id']}: item {i} not in roadmap")
known = {r["section_id"] for r in reqs} | {r["chapter_id"] for r in reqs} | {r["req_id"] for r in reqs}
for k in list(d["asvs"].SECTION) + list(d["asvs"].REQ) + list(d["asvs"].NA):
    if k not in known:
        err(f"ASVS key {k} matches no L1/L2 requirement")

# 3. threats and abuse cases
thr = d["thr"]
ids = set()
for tid, comp, tb, stride, threat, control, its, resid in thr.THREATS:
    if tid in ids:
        err(f"duplicate threat {tid}")
    ids.add(tid)
    if comp not in thr.COMPONENTS:
        err(f"{tid}: unknown component {comp}")
    if tb not in thr.BOUNDARIES:
        err(f"{tid}: unknown boundary {tb}")
    if not set(stride.split(",")) <= set("STRIDE"):
        err(f"{tid}: bad STRIDE {stride}")
    if not control or not its:
        err(f"{tid}: needs a control and an owning item")
    for i in its:
        if i not in items:
            err(f"{tid}: item {i} not in roadmap")
    if resid not in ("Low", "Medium", "High"):
        err(f"{tid}: residual must be Low/Medium/High")
for comp in thr.COMPONENTS:
    if not any(t[1] == comp for t in thr.THREATS):
        err(f"component {comp} has no threats")
for a in thr.ABUSE:
    if not a[4] or not a[5]:
        err(f"{a[0]}: needs controls and an owning item")
    for i in a[5]:
        if i not in items:
            err(f"{a[0]}: item {i} not in roadmap")
    ids.add(a[0])
for need in ("spam outreach", "mass applying", "scraping misuse"):
    if not any(need in a[1].lower() for a in thr.ABUSE):
        err(f"required abuse case missing: {need}")

# security acceptance criteria
for i, crit in d["acc"].SEC.items():
    if i not in items:
        err(f"security acceptance for unknown item {i}")
    for c in crit:
        for ref in re.findall(r"\b(TM-[A-Z]+-\d+|AB-\d+)\b", c):
            if ref not in ids:
                err(f"{i}: security acceptance cites unknown {ref}")

for ref in set(re.findall(r"\b(TM-[A-Z]+-\d+|AB-\d+)\b", (secdocs.SEC / "threat-model.md").read_text(encoding="utf-8"))):
    if ref not in ids:
        err(f"threat-model.md cites unknown {ref}")

# 4. MASVS v2 (T-940)
if hashlib.sha256(secdocs.MASVS_CSV.read_bytes()).hexdigest() != MASVS_SHA256:
    err("masvs/masvs-2.1.0-en.csv changed; re-check the map and update MASVS_SHA256")
mcontrols = [r["control_id"] for r in secdocs.masvs_controls()]
if len(mcontrols) != 24:
    err(f"expected 24 MASVS controls, found {len(mcontrols)}")
for problem in secdocs.masvs_problems(d["masvs"].MASVS, mcontrols, items):
    err(problem)

# S5: subprocessors (T-510 part 2, docs/design/T-510.md section 6)
import json  # noqa: E402

subs = d["sub"].SUBPROCESSORS
seen_sub = set()
for r in subs:
    n = r["name"]
    if n in seen_sub:
        err(f"S5: duplicate subprocessor {n}")
    seen_sub.add(n)
    for f in ("purpose", "dataClasses", "region", "trainingTerms", "retention"):
        if not r.get(f):
            err(f"S5: {n}: missing {f}")
    if not isinstance(r.get("sdkPackages"), list) or (not r["sdkPackages"] and not r.get("sdkNone")):
        err(f"S5: {n}: sdkPackages needs a package, or sdkNone saying how we call the vendor without one")
    if not str(r.get("region", "")).startswith("United States"):
        err(f"S5: {n}: region must be the United States (ADR-0016)")
    if r.get("adr") is not None:
        if not (secdocs.REPO / "docs/adr" / (r["adr"] + ".md")).exists():
            err(f"S5: {n}: ADR {r['adr']} does not exist")
    elif not r.get("adrPending"):
        err(f"S5: {n}: no ADR and no adrPending reason")
    if r.get("dpaSignedOn") is not None and not re.fullmatch(r"\d{4}-\d\d-\d\d", str(r["dpaSignedOn"])):
        err(f"S5: {n}: dpaSignedOn must be an ISO date or None")
for pat, vendor in secdocs.KNOWN_VENDOR_SDKS.items():
    if vendor not in seen_sub:
        err(f"S5: known vendor {vendor} (SDK {pat}) has no row")
for gap in secdocs.vendor_gaps((secdocs.REPO / "pnpm-lock.yaml").read_text(encoding="utf-8"), subs):
    err(f"S5: {gap}")
pending = [r["name"] for r in subs if r.get("adr") is None]

# S7: the AI consent disclosure and its version (T-924, docs/design/T-924.md D2)
_aic = d["aic"]
if not isinstance(_aic.AI_CONSENT_VERSION, int) or _aic.AI_CONSENT_VERSION < 1:
    err("S7: AI_CONSENT_VERSION must be a positive integer")
elif _aic.AI_CONSENT_VERSION not in _aic.AI_CONSENT_DIGESTS:
    err(f"S7: AI_CONSENT_DIGESTS has no entry for version {_aic.AI_CONSENT_VERSION}")
elif _aic.AI_CONSENT_DIGESTS[_aic.AI_CONSENT_VERSION] != secdocs.ai_disclosure_digest(d):
    err("S7: the AI consent disclosure changed but AI_CONSENT_VERSION did not; bump the version and add its "
        f"digest {secdocs.ai_disclosure_digest(d)} to AI_CONSENT_DIGESTS (or, for a wording-only change, replace the "
        "current version's digest)")
if sorted(_aic.AI_CONSENT_DIGESTS) != list(range(1, max(_aic.AI_CONSENT_DIGESTS, default=0) + 1)):
    err("S7: AI_CONSENT_DIGESTS must hold every version from 1 to the current one")
if not any(r.get("ai") for r in subs):
    err("S7: no subprocessor row is flagged ai")
for r in subs:
    if r.get("ai") and set(r["ai"]) != {"provider", "does"}:
        err(f"S7: {r['name']}: ai must be exactly provider and does")

# S8: the send approval text and its version (T-955, docs/design/T-955.md D3)
_sap = d["sap"]
if not isinstance(_sap.SEND_APPROVAL_VERSION, int) or _sap.SEND_APPROVAL_VERSION < 1:
    err("S8: SEND_APPROVAL_VERSION must be a positive integer")
elif _sap.SEND_APPROVAL_VERSION not in _sap.SEND_APPROVAL_DIGESTS:
    err(f"S8: SEND_APPROVAL_DIGESTS has no entry for version {_sap.SEND_APPROVAL_VERSION}")
elif _sap.SEND_APPROVAL_DIGESTS[_sap.SEND_APPROVAL_VERSION] != secdocs.send_approval_digest(d):
    err("S8: the send approval text changed but SEND_APPROVAL_VERSION did not; bump the version and add its "
        f"digest {secdocs.send_approval_digest(d)} to SEND_APPROVAL_DIGESTS (or, for a wording-only change, replace "
        "the current version's digest)")
if sorted(_sap.SEND_APPROVAL_DIGESTS) != list(range(1, max(_sap.SEND_APPROVAL_DIGESTS, default=0) + 1)):
    err("S8: SEND_APPROVAL_DIGESTS must hold every version from 1 to the current one")

# S6: counsel review record shape (G4)
rv_path = secdocs.REPO / "docs/legal/review.json"
try:
    rv = json.loads(rv_path.read_text(encoding="utf-8"))
except (OSError, ValueError) as e:
    rv = None
    err(f"S6: docs/legal/review.json unreadable: {e}")
if rv is not None:
    if set(rv) - {"_comment", "policyVersion", "documents"}:
        err("S6: review.json has unknown keys")
    if rv.get("policyVersion") is not None and not isinstance(rv["policyVersion"], str):
        err("S6: policyVersion must be a string or null")
    docs = rv.get("documents")
    need = {"privacy-policy", "terms-of-service", "state-privacy-notices", "subprocessors",
            "employer-question-register", "employer-self-id-wording"}
    if not isinstance(docs, dict) or set(docs) != need:
        err(f"S6: review.json documents must be an object with exactly the keys {sorted(need)}")
        docs = {}
    for name, x in docs.items():
        if not isinstance(x, dict) or set(x) != {"path", "counselReviewedOn", "reviewer"}:
            err(f"S6: {name}: keys must be path, counselReviewedOn, reviewer")
            continue
        if x["path"] is not None and not (secdocs.REPO / x["path"]).exists():
            err(f"S6: {name}: path {x['path']} does not exist")
        on = x["counselReviewedOn"]
        if on is not None:
            if not (isinstance(on, str) and re.fullmatch(r"\d{4}-\d\d-\d\d", on)):
                err(f"S6: {name}: counselReviewedOn must be an ISO date or null")
            if not x["reviewer"]:
                err(f"S6: {name}: a reviewed document needs a reviewer")
            if name == "privacy-policy" and rv.get("policyVersion") is None:
                err("S6: a reviewed privacy policy needs policyVersion set")

# generated docs up to date
for path, text in secdocs.outputs(d).items():
    if not path.exists() or path.read_text(encoding="utf-8") != text:
        err(f"{path.relative_to(secdocs.REPO)} is stale; run docs/security/tools/gen.py")

if errors:
    print("\n".join("FAIL " + e for e in errors))
    sys.exit(1)
cols = sum(len(t["cols"]) for t in d["cls"].T)
print(f"OK: {len(d['cls'].T)} tables / {cols} columns classified; {len(reqs)} ASVS L1+L2 requirements resolved; "
      f"{len(thr.THREATS)} threats and {len(thr.ABUSE)} abuse cases owned; {len(mcontrols)} MASVS controls resolved; security acceptance on {len(d['acc'].SEC)} items; "
      f"{len(subs)} subprocessor rows" + (f" (ADR pending: {', '.join(pending)})" if pending else ""))
