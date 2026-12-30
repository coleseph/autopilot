"""Shared loader and renderers for the security register (T-005). Standard library only."""
import csv
import hashlib
import json
import importlib.util
import pathlib
import re

SEC = pathlib.Path(__file__).resolve().parent.parent
REPO = SEC.parent.parent
REG = SEC / "register"
ASVS_CSV = SEC / "asvs" / "asvs-5.0.0-en.csv"
MASVS_CSV = SEC / "masvs" / "masvs-2.1.0-en.csv"
CLASSES = ("S0", "S1", "S2", "S3")
FLAGS = set("EKHNUPF")
BEGIN, END = "<!-- BEGIN GENERATED: {} -->", "<!-- END GENERATED: {} -->"


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load():
    plan, mobile = plan_items()
    return dict(
        cls=_load(REG / "classification.py", "sec_classification"),
        asvs=_load(REG / "asvs_map.py", "sec_asvs"),
        thr=_load(REG / "threats.py", "sec_threats"),
        acc=_load(REG / "item_security.py", "sec_item_security"),
        sub=_load(REG / "subprocessors.py", "sec_subprocessors"),
        aic=_load(REG / "ai_consent.py", "sec_ai_consent"),
        sap=_load(REG / "send_approval.py", "sec_send_approval"),
        items={**plan, **mobile},
        mobile=set(mobile),
        masvs=_load(REG / "masvs_map.py", "sec_masvs"),
    )


def plan_items():
    """(main plan items, mobile plan items), each {id: item}. The mobile plan (docs/plan/mobile, T-901..T-943)
    keeps its own item list; the register accepts owners from both (T-940)."""
    plan = {i["id"]: i for i in _load(REPO / "docs/plan/tools/items.py", "plan_items").I}
    mobile = {i["id"]: i for i in _load(REPO / "docs/plan/mobile/tools/items_mobile.py", "plan_items_mobile").I}
    both = sorted(plan.keys() & mobile.keys())
    if both:
        raise ValueError(f"item ids in both plans: {', '.join(both)}")
    return plan, mobile


def mobile_gated(thr, mobile):
    """Threat and abuse-case ids whose owning items are all mobile-plan items. The mobile launch gate (T-943)
    re-reviews these; the public-beta gate's G8 does not, because nothing they cover ships before the app."""
    rows = [(t[0], t[6]) for t in thr.THREATS] + [(a[0], a[5]) for a in thr.ABUSE]
    return {rid for rid, owners in rows if owners and all(i in mobile for i in owners)}


def asvs_requirements(levels=("1", "2")):
    with ASVS_CSV.open(newline="", encoding="utf-8") as f:
        return [r for r in csv.DictReader(f) if r["L"] in levels]


def masvs_controls():
    with MASVS_CSV.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


MASVS_KEYS = {"items", "control", "evidence", "na"}


def masvs_problems(mmap, controls, items):
    """Problems with the MASVS map: every control present and only those, and each entry has items (known ones)
    and a control text, or only a non-empty N/A reason. Evidence paths must exist."""
    out = []
    for cid in controls:
        row = mmap.get(cid)
        if row is None:
            out.append(f"MASVS {cid}: not mapped and not N/A")
            continue
        if set(row) - MASVS_KEYS:
            out.append(f"MASVS {cid}: unknown keys {sorted(set(row) - MASVS_KEYS)}")
        if "na" in row:
            if not row["na"] or set(row) != {"na"}:
                out.append(f"MASVS {cid}: an N/A entry has only a non-empty reason")
            continue
        if not row.get("items") or not row.get("control"):
            out.append(f"MASVS {cid}: needs items and a control")
        out += [f"MASVS {cid}: item {i} not in roadmap" for i in row.get("items", []) if i not in items]
        out += [f"MASVS {cid}: evidence {ev} does not exist" for ev in row.get("evidence", [])
                if not (REPO / ev).exists()]
    out += [f"MASVS key {cid} matches no control" for cid in mmap if cid not in controls]
    return out


def resolve_asvs(mod, req):
    """Return (items, text, is_na) for one requirement row, or (None, None, None) if unmapped."""
    rid, sec, ch = req["req_id"], req["section_id"], req["chapter_id"]
    if rid in mod.REQ:
        items, text = mod.REQ[rid]
        return (items or [], text, items is None)
    for key in (rid, sec, ch):
        if key in mod.NA:
            return ([], mod.NA[key], True)
    items, text = mod.SECTION.get(sec, ([], ""))
    if items:
        return (items, text, False)
    return (None, None, None)


def _cell(s):
    return str(s).replace("|", "\\|").replace("\n", " ")


def _first_sentence(s, n=220):
    s = s.replace("\\_", "_").strip()
    return s if len(s) <= n else s[: n - 1].rsplit(" ", 1)[0] + "…"


# ------------------------------------------------------------------ renderers
def render_classification(d):
    m = d["cls"]
    tables = m.T
    cols = [c for t in tables for c in t["cols"]]
    cnt = {k: sum(1 for c in cols if c["cls"] == k) for k in CLASSES}
    o = ["# Data classification register", "",
         "Generated from `register/classification.py` by `tools/gen.py`; edit the register, not this file. "
         "T-101 builds the schema against this register and a CI test keeps them in step.", "",
         "## 1. Classes and handling rules", "",
         "| Class | Meaning | At rest | In transit / to models | Logs and traces | Access |",
         "|---|---|---|---|---|---|",
         "| **S3** special category | EEO race/ethnicity/gender, disability, veteran, criminal history, date of birth, government IDs, and objects that contain them (traces, exports, submitted-answer snapshots) | Field-level AES-256-GCM with the user's DEK (row id as AAD); objects DEK-encrypted before upload | Never to any model (`never_llm`); decrypted only in the fill-plan builder or an export the user requested with step-up | Never logged, not even redacted | Owner only; support never; view audited |",
         "| **S2** sensitive PII | Contact details, resume files, work authorization, salary, location, email metadata, third-party contacts, credentials | RDS/S3 encryption with KMS; credentials (K) with a dedicated KMS key; identifiers that only need matching stored as keyed hashes (H) | TLS 1.2+; only to model routes that declare the field, and never if flagged N | Redacted by the logger | Owner via RLS; support only with a user grant |",
         "| **S1** user content | Experience facts, answers that are not S2/S3, tailored materials, preferences, scores, ids, timestamps | Storage-level encryption | Model routes that declare the field | Allowed as ids/enums; free text redacted | Owner via RLS |",
         "| **S0** public | Job postings, boards, companies, title catalog, intent taxonomy | Storage-level encryption | Unrestricted | Allowed | All users read; only workers write |", "",
         "Flags: **E** field-level DEK encryption (`enc_*`), **K** dedicated KMS key, **H** keyed hash only, "
         "**N** `never_llm`, **U** untrusted third-party text (prompt-injection carrier; read only by tool-less, schema-only routes), "
         "**P** pointer (class is that of the referenced object), **F** free text or user-authored content (never readable by the analytics role).", "",
         "Free-text S1 fields can hold anything a user types. They are treated as S1 by default; the redacting logger never prints free text at all, and user content is never used for cross-user analytics.", "",
         "## 2. Summary", "",
         f"{len(tables)} tables, {len(cols)} columns: " + ", ".join(f"{cnt[k]} {k}" for k in reversed(CLASSES)) + ".", "",
         "| Table | Domain | Owner | RLS | Highest class | Owning item | Retention |", "|---|---|---|---|---|---|---|"]
    for t in tables:
        hi = max(c["cls"] for c in t["cols"])
        o.append(f"| [`{t['name']}`](#{t['name']}) | {t['domain']} | {t['owner']} | {'yes' if t['rls'] else 'no'} | {hi} | {t['item']} | {_cell(t['retention'])} |")
    o += ["", "## 3. Columns by table", ""]
    dom = None
    for t in tables:
        if t["domain"] != dom:
            dom = t["domain"]
            o += [f"### {dom}", ""]
        o.append(f"#### {t['name']}")
        o.append("")
        o.append(f"Owner **{t['owner']}** · RLS **{'yes' if t['rls'] else 'no'}** · item {t['item']} · retention: {t['retention']}")
        if t["note"]:
            o.append(f"\n{t['note']}")
        o += ["", "| Column | Class | Flags | Note |", "|---|---|---|---|"]
        for c in t["cols"]:
            o.append(f"| `{c['name']}` | {c['cls']} | {c['flags'] or ''} | {_cell(c['note'])} |")
        o.append("")
    return "\n".join(o)


def render_asvs(d):
    reqs = asvs_requirements()
    mod = d["asvs"]
    o = ["# ASVS 5.0 Level 2 map", "",
         "Every OWASP ASVS 5.0.0 Level 1 and Level 2 requirement, mapped to the roadmap item that implements it or marked N/A with a reason. "
         "Generated from `register/asvs_map.py` and the vendored `asvs/asvs-5.0.0-en.csv` by `tools/gen.py`. "
         "T-510 verifies each mapped row before public launch.", "",
         "ASVS text © OWASP Foundation, CC BY-SA 4.0 (https://github.com/OWASP/ASVS). Requirement text is shortened here; the CSV holds the full wording.", "",
         "## Summary", "", "| Chapter | L1 | L2 | Mapped | N/A |", "|---|---|---|---|---|"]
    rows = []
    for r in reqs:
        items, text, na = resolve_asvs(mod, r)
        rows.append((r, items, text, na))
    chapters = []
    for r, *_ in rows:
        if r["chapter_id"] not in [c[0] for c in chapters]:
            chapters.append((r["chapter_id"], r["chapter_name"]))
    for cid, cname in chapters:
        rr = [x for x in rows if x[0]["chapter_id"] == cid]
        o.append(f"| {cid} {cname} | {sum(x[0]['L']=='1' for x in rr)} | {sum(x[0]['L']=='2' for x in rr)} | {sum(not x[3] for x in rr)} | {sum(bool(x[3]) for x in rr)} |")
    o.append(f"| **Total** | **{sum(x[0]['L']=='1' for x in rows)}** | **{sum(x[0]['L']=='2' for x in rows)}** | **{sum(not x[3] for x in rows)}** | **{sum(bool(x[3]) for x in rows)}** |")
    by_item = {}
    for r, items, _, na in rows:
        for i in items or []:
            by_item.setdefault(i, []).append(r["req_id"])
    o += ["", "## Requirements per item", "", "| Item | Title | Requirements |", "|---|---|---|"]
    for i in sorted(by_item):
        o.append(f"| {i} | {d['items'].get(i, {}).get('title', 'UNKNOWN ITEM')} | {len(by_item[i])} |")
    for cid, cname in chapters:
        o += ["", f"## {cid} {cname}", "", "| Req | L | Requirement | Items | Control or N/A reason |", "|---|---|---|---|---|"]
        for r, items, text, na in rows:
            if r["chapter_id"] != cid:
                continue
            who = "N/A" if na else (", ".join(items) if items else "UNMAPPED")
            o.append(f"| {r['req_id']} | {r['L']} | {_cell(_first_sentence(r['req_description']))} | {who} | {_cell(text)} |")
    return "\n".join(o)


def render_masvs(d):
    mod, items = d["masvs"].MASVS, d["items"]
    rows = masvs_controls()
    o = ["# MASVS v2 map (mobile app)", "",
         "Every OWASP MASVS 2.1.0 control, mapped to the roadmap items that meet it in the mobile app, or marked N/A "
         "with the reason. Generated from `register/masvs_map.py` and the vendored `masvs/masvs-2.1.0-en.csv` by "
         "`tools/gen.py`. The mobile launch gate (T-943) checks each mapped control against the built app.", "",
         "MASVS text © OWASP Foundation, CC BY-SA 4.0 (https://github.com/OWASP/masvs).", "",
         f"Mapped: {sum('na' not in mod.get(r['control_id'], {'na': 1}) for r in rows)}. "
         f"N/A at launch: {sum('na' in mod.get(r['control_id'], {}) for r in rows)}."]
    group = None
    for r in rows:
        if r["group_id"] != group:
            group = r["group_id"]
            o += ["", f"## {group} {r['group_name']}", "",
                  "| Control | Items | How the app meets it, or why N/A | Evidence |", "|---|---|---|---|"]
        e = mod.get(r["control_id"], {})
        if "na" in e:
            o.append(f"| {r['control_id']}: {_cell(r['control'])} | N/A | {_cell(e['na'])} | |")
        else:
            who = ", ".join(f"{i} {items.get(i, {}).get('title', 'UNKNOWN ITEM')}" for i in e.get("items", [])) or "UNMAPPED"
            ev = ", ".join(f"`{x}`" for x in e.get("evidence", []))
            o.append(f"| {r['control_id']}: {_cell(r['control'])} | {_cell(who)} | {_cell(e.get('control', ''))} | {ev} |")
    return "\n".join(o)


def render_threats(d):
    m = d["thr"]
    o = ["### Trust boundaries", "", "| Id | Boundary | Threats |", "|---|---|---|"]
    for tb, desc in m.BOUNDARIES.items():
        o.append(f"| {tb} | {desc} | {sum(t[2] == tb for t in m.THREATS)} |")
    o.append("")
    for comp, desc in m.COMPONENTS.items():
        ts = [t for t in m.THREATS if t[1] == comp]
        if not ts:
            continue
        o += [f"### {comp}: {desc}", "", "| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |", "|---|---|---|---|---|---|---|"]
        for tid, _, tb, stride, threat, control, items, resid in ts:
            o.append(f"| {tid} | {tb} | {stride} | {_cell(threat)} | {_cell(control)} | {', '.join(items)} | {resid} |")
        o.append("")
    o += ["### STRIDE coverage", "", "| Component | S | T | R | I | D | E |", "|---|---|---|---|---|---|---|"]
    for comp in m.COMPONENTS:
        ts = [t for t in m.THREATS if t[1] == comp]
        if ts:
            o.append(f"| {comp} | " + " | ".join(str(sum(L in t[3].split(",") for t in ts) or "·") for L in "STRIDE") + " |")
    return "\n".join(o)


def render_abuse(d):
    m = d["thr"]
    o = ["# Abuse cases", "",
         "Ways the product itself could be misused, by users or through users, with the control that stops each and the item that owns it. "
         "Generated from `register/threats.py` by `tools/gen.py`.", "",
         "| Id | Abuse case | Owner items |", "|---|---|---|"]
    for a in m.ABUSE:
        o.append(f"| [{a[0]}](#{a[0].lower()}) | {a[1]} | {', '.join(a[5])} |")
    for aid, name, actor, scenario, controls, items, signal in m.ABUSE:
        o += ["", f"## {aid}", "", f"**{name}**", "",
              f"- **Actor and goal:** {actor}", f"- **How:** {scenario}", f"- **Controls:** {controls}",
              f"- **Owner items:** {', '.join(items)}", f"- **Detection signal:** {signal}"]
    return "\n".join(o)


def render_subprocessors(d):
    subs = d["sub"].SUBPROCESSORS
    o = ["# Subprocessors", "",
         "<!-- Generated from docs/security/register/subprocessors.py by docs/security/tools/gen.py. Do not edit. -->", "",
         "These vendors handle personal data to run Autopilot. All data stays in the United States (ADR-0016). "
         "Push notices to the mobile app carry no user content and are delivered to the phone by Apple's and Google's own networks. "
         "No vendor may train models on your data. Self-identification answers and other S3 data are encrypted with a key "
         "specific to your account and are never sent to an AI provider.", "",
         "| Vendor | What it does | Data it can see | Region | Training and retention |", "|---|---|---|---|---|"]
    for s in subs:
        if s["subprocessor"]:
            o.append(f"| {_cell(s['name'])} | {_cell(s['purpose'])} | {_cell('; '.join(s['dataClasses']))} | {_cell(s['region'])} | "
                     f"{_cell(s['trainingTerms'])} {_cell(s['retention'])} |")
    srcs = [s for s in subs if not s["subprocessor"]]
    if srcs:
        o += ["", "## Data sources you connect", "", "| Source | What we read | Terms |", "|---|---|---|"]
        for s in srcs:
            o.append(f"| {_cell(s['name'])} | {_cell(s['purpose'])} | {_cell(s['trainingTerms'])} {_cell(s['retention'])} |")
    return "\n".join(o)


def ai_disclosure(d):
    """The consent disclosure (T-924): providers from the subprocessor rows flagged `ai`, then the register text."""
    a = d["aic"]
    providers = []
    for r in d["sub"].SUBPROCESSORS:
        if r.get("ai"):
            providers.append(dict(
                name=r["ai"]["provider"], does=r["ai"]["does"], region=r["region"],
                training=r["trainingTerms"]))
    return dict(
        providers=providers, sent=list(a.SENT), neverSent=list(a.NEVER_SENT), without=list(a.WITHOUT),
        retention=a.RETENTION, pendingCounsel=bool(a.PENDING_COUNSEL))


def ai_disclosure_digest(d):
    """sha256 of the canonical JSON of the disclosure; recorded per version in ai_consent.AI_CONSENT_DIGESTS."""
    blob = json.dumps(ai_disclosure(d), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def send_approval_text(d):
    """The fixed text of the send approval as a plain dict (T-955)."""
    a = d["sap"]
    return dict(
        title=a.TITLE, intro=a.INTRO, labels=dict(a.LABELS),
        answerGroups=[dict(g) for g in a.ANSWER_GROUPS], answersNote=a.ANSWERS_NOTE,
        checked=a.CHECKED, stopping=a.STOPPING, pendingCounsel=bool(a.PENDING_COUNSEL))


def send_approval_digest(d):
    """sha256 of the canonical JSON of the text; recorded per version in send_approval.SEND_APPROVAL_DIGESTS."""
    blob = json.dumps(send_approval_text(d), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def render_send_approval_ts(d):
    version = d["sap"].SEND_APPROVAL_VERSION
    return (
        "// GENERATED by docs/security/tools/gen.py from docs/security/register/send_approval.py (T-955). Do not edit.\n"
        "// check.py (S8) fails when the text changes and SEND_APPROVAL_VERSION does not.\n"
        f"export const SEND_APPROVAL_VERSION = {version};\n"
        f"export const SEND_APPROVAL_DIGEST = '{send_approval_digest(d)}';\n"
        f"export const SEND_APPROVAL_TEXT = {_ts(send_approval_text(d))} as const;\n"
    )


def _ts(v, indent=0):
    """TypeScript literal for JSON-like data, single quotes, 2-space indent, trailing commas."""
    pad = "  " * indent
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, str):
        if "'" in v or "\\" in v:
            return json.dumps(v, ensure_ascii=False)
        return "'" + v + "'"
    if isinstance(v, list):
        if not v:
            return "[]"
        return "[\n" + "".join(f"{pad}  {_ts(x, indent + 1)},\n" for x in v) + pad + "]"
    if isinstance(v, dict):
        return "{\n" + "".join(f"{pad}  {k}: {_ts(x, indent + 1)},\n" for k, x in v.items()) + pad + "}"
    raise TypeError(type(v))


def render_ai_consent_ts(d):
    version = d["aic"].AI_CONSENT_VERSION
    return (
        "// GENERATED by docs/security/tools/gen.py from docs/security/register/ai_consent.py and the `ai` rows of\n"
        "// docs/security/register/subprocessors.py (T-924). Do not edit. check.py (S7) fails when the text changes\n"
        "// and AI_CONSENT_VERSION does not.\n"
        f"export const AI_CONSENT_VERSION = {version};\n"
        f"export const AI_DISCLOSURE_DIGEST = '{ai_disclosure_digest(d)}';\n"
        f"export const AI_DISCLOSURE = {_ts(ai_disclosure(d))} as const;\n"
    )


# Vendor SDKs we know of (doc 05 section 6). A name ending in "/" is a whole npm scope.
KNOWN_VENDOR_SDKS = {
    "@anthropic-ai/": "Anthropic", "voyageai": "Voyage AI", "@workos-inc/": "WorkOS", "stripe": "Stripe",
    "@sentry/": "Sentry", "@aws-sdk/": "Amazon Web Services", "googleapis": "Google (Gmail)",
    "google-auth-library": "Google (Gmail)",
    "firebase": "Google (Firebase Cloud Messaging)", "firebase-admin": "Google (Firebase Cloud Messaging)",
    "@firebase/": "Google (Firebase Cloud Messaging)", "@react-native-firebase/": "Google (Firebase Cloud Messaging)",
}


def lockfile_packages(text):
    """Package names (no versions) from the `packages:` section of a pnpm v9 lockfile."""
    sec = text.split("\npackages:\n", 1)[1].split("\nsnapshots:\n", 1)[0] if "\npackages:\n" in text else ""
    names = set()
    for m in re.finditer(r"^  '?(@?[^@\s'][^@\s']*)@\d", sec, re.M):
        names.add(m.group(1))
    return names


def _covers(pattern, name):
    return name.startswith(pattern) if pattern.endswith("/") else name == pattern


def vendor_gaps(lock_text, subs):
    """Known vendor SDKs in the lockfile whose vendor has no row (or whose row does not list that package)."""
    rows = {}
    for r in subs:
        rows[r["name"]] = r
    gaps = []
    for name in sorted(lockfile_packages(lock_text)):
        for pat, vendor in KNOWN_VENDOR_SDKS.items():
            if not _covers(pat, name):
                continue
            row = rows.get(vendor)
            if row is None:
                gaps.append(f"{name} (vendor {vendor}) has no row in register/subprocessors.py")
            elif not any(_covers(q, name) for q in row["sdkPackages"]):
                gaps.append(f"{name} is not in the sdkPackages of {vendor}")
    return gaps


def splice(text, key, body):
    b, e = BEGIN.format(key), END.format(key)
    pat = re.compile(re.escape(b) + r".*?" + re.escape(e), re.S)
    assert pat.search(text), f"markers for {key} missing"
    return pat.sub(lambda _: f"{b}\n{body}\n{e}", text)


def outputs(d):
    """Map of file path -> expected content."""
    tm_path = SEC / "threat-model.md"
    tm = splice(tm_path.read_text(encoding="utf-8"), "threats", render_threats(d))
    return {
        SEC / "data-classification.md": render_classification(d) + "\n",
        SEC / "asvs-map.md": render_asvs(d) + "\n",
        SEC / "masvs-map.md": render_masvs(d) + "\n",
        SEC / "abuse-cases.md": render_abuse(d) + "\n",
        tm_path: tm,
        REPO / "docs/legal/subprocessors.md": render_subprocessors(d) + "\n",
        REPO / "packages/contracts/src/ai-consent.generated.ts": render_ai_consent_ts(d),
        REPO / "packages/contracts/src/send-approval.generated.ts": render_send_approval_ts(d),
    }
