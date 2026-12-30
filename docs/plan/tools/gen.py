import sys, collections
sys.path.insert(0,__import__('os').path.dirname(__file__))
from items import I
import os
OUT=(sys.argv[1].rstrip('/')+'/') if len(sys.argv)>1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '')  # docs/plan/ next to tools/
# Security acceptance criteria from the T-005 register (docs/security/register/item_security.py), when present.
_sec=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','security','register','item_security.py')
if os.path.exists(_sec):
    import importlib.util as _u
    _sp=_u.spec_from_file_location('item_security',_sec); _m=_u.module_from_spec(_sp); _sp.loader.exec_module(_m)
    for _i in I:
        if _i['id'] in _m.SEC: _i['sec']=_m.SEC[_i['id']]
byid={i['id']:i for i in I}
for i in I:
    for d in i['deps']: assert d in byid,(i['id'],d)
WAVES={0:"W0 — Foundations and guardrails",1:"W1 — Platform primitives",2:"W2 — Profile, onboarding and answers",3:"W3 — Discovery and matching",4:"W4 — Tailoring and applying",5:"W5 — Inbox, tracking, insights, billing and launch gate",6:"W6 — Interview coach and agents",7:"W7 — Audit 1 remediation: make it run, then make it scale",8:"W8 — Audit 2 remediation: prove it, trace it, keep it fast",10:"W10 — Job board, zero-click applying and employers",11:"W11 — Audit 3 remediation: a full job database, events, interview preparation and journeys",12:"W12 — Landing page chat: matches before an account"}  # W9 is the mobile plan (docs/plan/mobile)
MODEL={"O":"Opus 5.5","OS":"Opus 5.5 design → Sonnet 5.5 impl","S":"Sonnet 5.5","F":"Fable 5.2"}
LANE={"P":"Platform","S":"Security","D":"Data & discovery","A":"Apply engine","U":"User-facing UI","I":"Inbox & insights","C":"Coach & agents"}
# layers
layer={}
def L(x):
    if x in layer: return layer[x]
    i=byid[x]; layer[x]=1+max([L(d) for d in i['deps']],default=0); return layer[x]
for i in I: L(i['id'])
# dependents
dependents=collections.defaultdict(list)
for i in I:
    for d in i['deps']: dependents[d].append(i['id'])
# critical path length (longest chain weighted by size)
W={"S":1,"M":2,"L":3,"XL":5}
memo={}
def cp(x):
    if x in memo: return memo[x]
    i=byid[x]; best=max([cp(d) for d in i['deps']],default=(0,[]))
    memo[x]=(best[0]+W[i['size']],best[1]+[x]); return memo[x]
crit=max((cp(i['id']) for i in I))
def model_label(i):
    m=MODEL[i['model']]
    if i['review'] and i['model']!='O': m+=" (second-lane review)" if i['model']=='F' else " (Opus review)"
    return m
# ---------- 08 roadmap ----------
o=[]
o.append("# 08 — Implementation roadmap\n")
o.append("Waves W0–W8 and W10–W12 (W9 is the [mobile plan](./mobile/00_README.md)), each item a `T-xxx` block. Every item names its model (doc 09 explains why), its lane, what it depends on, which open decisions block it, the hot file group it shares with other items (doc 10 collision rules), and its acceptance criteria and tests (the definition of done with doc 06 §6).\n")
o.append("**Reading protocol for a coding session.** (1) repo `CLAUDE.md`; (2) your item block here; (3) the ADRs it cites; (4) the architecture section it touches in doc 04 and the security rules in doc 05; (5) the actual code. The code is the truth; if it contradicts the block, stop and report rather than improvise.\n")
o.append("**Security acceptance** lines come from the T-005 register (`docs/security/register/item_security.py`) and are part of the definition of done. `TM-*` ids are threats in `docs/security/threat-model.md`; `AB-*` ids are abuse cases in `docs/security/abuse-cases.md`.\n")
cnt=collections.Counter(i['model'] for i in I)
o.append("## Summary\n")
o.append("| Wave | Items | Opus 5.5 | Opus design → Sonnet impl | Sonnet 5.5 | Fable 5.2 | S / M / L / XL | Critical / High |")
o.append("|---|---|---|---|---|---|---|---|")
for w in WAVES:
    its=[i for i in I if i['wave']==w]; c=collections.Counter(i['model'] for i in its); s=collections.Counter(i['size'] for i in its); p=collections.Counter(i['pri'] for i in its)
    o.append(f"| {WAVES[w]} | {len(its)} | {c['O']} | {c['OS']} | {c['S']} | {c['F']} | {s['S']} / {s['M']} / {s['L']} / {s['XL']} | {p['CRITICAL']} / {p['HIGH']} |")
s=collections.Counter(i['size'] for i in I); p=collections.Counter(i['pri'] for i in I)
o.append(f"| **Total** | **{len(I)}** | **{cnt['O']}** | **{cnt['OS']}** | **{cnt['S']}** | **{cnt['F']}** | {s['S']} / {s['M']} / {s['L']} / {s['XL']} | {p['CRITICAL']} / {p['HIGH']} |\n")
o.append("## Wave gates\n")
gates={0:"Repo, CI security gates, cloud session setup, fixtures and the real-employer guard exist; ADRs accepted. Nothing else merges until T-002, T-003 and T-008 are in.",
1:"A request can authenticate, read and write its own data only (RLS proven), encrypt S3-class fields, call a model only through the gateway with budgets and replay, and move an application through the state machine durably.",
2:"A new user can finish onboarding: titles, profile, resume → facts, standard and title-pack answers, targets.",
3:"Jobs flow in from public boards, are enriched once, matched with explained scores, and sorted into lanes with reasons.",
4:"A One-tap application can be tailored with provenance, reviewed, filled by the extension on a fixture and on cole's own real application, submitted by the user, and snapshotted. Auto runner exists but stays off.",
5:"Inbox Phase 1 works, statuses update, insights show, billing and caps enforced; launch gate T-510 passed → public beta.",
6:"Interview coach and agents live behind approvals.",
7:"Findings in doc 12 closed: every process starts from environment variables and is deployed, discovery to review runs unattended and is proven by the full-stack system test (T-728), auth state and limits are shared across tasks, failures are visible, every navigation section has a real screen, and capacity numbers exist.",
8:"Findings in doc 14 closed: an active user stays signed in and limits key on the real visitor, coverage is measured and ratcheted, browser and system tests gate every merge, each acceptance criterion points at a test, one trace id follows an action through every process, and the web tier is observable.",
10:"Every job is searchable once, applications in cole's pilot are confirmed by employers at the rate of sends by hand before any system opens to others, a verified employer can post a job and receive an application in the app, and T-978 passes.",
11:"Findings in doc 19 closed: the full-size crawl rehearsal (T-832) goes from an empty database to 300,000 searchable jobs and keeps them fresh for a week, a school and an employer can run an event end to end, preparation covers every kind of interview, and each persona finishes their journey in the system test (T-859).",
12:"A visitor with no account describes a job, sees true counts, answers two questions, signs up without typing anything twice and turns on automatic applying in one conversation; the abuse rehearsal stays inside the guest budget, and T-874 passes."}
for w in WAVES: o.append(f"- **{WAVES[w]}:** {gates[w]}")
o.append(f"\n**Critical path** (size-weighted): {' → '.join(crit[1])}.\n")
for w in WAVES:
    o.append(f"\n---\n\n# {WAVES[w]}\n")
    for i in [x for x in I if x['wave']==w]:
        o.append(f"### {i['id']} — {i['title']}\n")
        o.append(f"- **Model:** {model_label(i)} · **Size:** {i['size']} · **Priority:** {i['pri']} · **Lane:** {i['lane']} ({LANE[i['lane']]})")
        o.append(f"- **Depends on:** {', '.join(i['deps']) or '—'}")
        o.append(f"- **Blocked by decisions:** {', '.join(i['dec']) or '—'}")
        o.append(f"- **Hot files / collision group:** `{i['hot']}`")
        o.append(f"- **Delivers:** {i['delivers']}")
        o.append("- **Acceptance criteria:** " + " ".join(f"({n+1}) {a}" for n,a in enumerate(i['acc'])))
        if i.get('sec'): o.append("- **Security acceptance (T-005):** " + " ".join(f"(S{n+1}) {a}" for n,a in enumerate(i['sec'])))
        o.append("- **Tests:** " + " | ".join(i['tests']))
        o.append("- **Files likely affected:** " + ", ".join(f"`{f}`" for f in i['files']))
        o.append(f"- **Why this model:** {i['why']}")
        if dependents[i['id']]: o.append(f"- **Unblocks:** {', '.join(dependents[i['id']])}")
        o.append("")
open(OUT+'08_IMPLEMENTATION_ROADMAP.md','w').write("\n".join(o))
# ---------- 09 model plan ----------
o=[]
o.append("# 09 — Model execution plan (Opus 5.5, Sonnet 5.5, and Fable 5.2 for W11)\n")
o.append("Waves W0 to W10 are built by two models: **Claude Opus 5.5** ($4 / $20 per million input/output tokens) and **Claude Sonnet 5.5** ($2 / $10). Opus costs twice as much per token, so it is used where its stronger reasoning prevents expensive or silent mistakes, and Sonnet does everything that is well specified. Prices from the Claude API model table (cached 2026-11-03). On 2026-12-28 cole asked for **Fable** runners for the audit 3 work, so W11 items are labelled Fable 5.2 (doc 20).\n")
o.append("## 1. Assignment principle\n")
o.append("Same rule as BF Xcape: assign by **ambiguity, blast radius and correctness risk, never by file count**.\n")
o.append("- **Opus 5.5** owns cross-cutting architecture, the data model and RLS, encryption and keys, the LLM gateway, the state machine and durable workflows, the lane policy, the provenance validator, the ATS adapter framework, unattended submission, the email classifier's safety envelope, the Gmail restricted-scope integration, agent guardrails and the launch gate. A mistake in any of these is either silent (a missed RLS policy returns zero rows, not an error) or wide (every application, every user).")
o.append("- **Opus 5.5 design → Sonnet 5.5 implementation** is used when a contract needs one coherent design pass before mechanical implementation. Opus's deliverable is a short design artifact in `docs/design/T-xxx.md` (types, interfaces, edge cases, acceptance tests as pending test names). Sonnet starts only when that artifact exists and implements against it without re-litigating it.")
o.append("- **Sonnet 5.5** owns UI screens, CRUD endpoints, connectors against an established framework, fixtures, seeds and content, renderers, and test expansion.\n")
o.append("## 2. Counts\n")
o.append(f"- Pure Opus 5.5: **{cnt['O']}** items")
o.append(f"- Opus 5.5 design → Sonnet 5.5 implementation: **{cnt['OS']}** items")
o.append(f"- Pure Sonnet 5.5: **{cnt['S']}** items")
o.append(f"- Fable 5.2 (W11): **{cnt['F']}** items")
rv=sum(1 for i in I if i['review'] and i['model'] not in ('O','F'))
o.append(f"- Sonnet work that gets an Opus 5.5 review before merge: **{rv}** items")
o.append(f"- Sonnet writes the code for **{cnt['S']+cnt['OS']} of {len(I)}** items; Opus designs or owns **{cnt['O']+cnt['OS']}**.\n")
o.append("## 3. Standing Opus review rule\n")
o.append("Any Sonnet change touching these invariant carriers gets an Opus 5.5 review of the diff before merge, whatever the item's size: `packages/db` (schema, RLS, migrations, tx), `packages/crypto`, `packages/llm-gateway`, `packages/core/state-machine`, `packages/core/policy`, `packages/core/provenance`, `packages/ats-core`, `apps/extension/src/background`, `infra`. Reviews read only the diff and the item block, so they are cheap.\n")
o.append("## 4. Token optimization rules\n")
o.append("1. **Effort levels.** Opus design sessions run at `high`; pure-Opus build items at `high` (raise to `xhigh` only for T-101, T-107, T-405 if a first pass misses acceptance). Sonnet implementation runs at `medium`, `high` for L/XL items. Reviews run at `medium`.")
o.append("2. **Narrow context.** A session reads CLAUDE.md, its own item block, the ADRs and design artifact it cites, and the files it touches. It does not read the whole plan package or unrelated packages. Item blocks are written to be self-sufficient for that reason.")
o.append("3. **Contracts first.** `packages/contracts` and the design artifacts give typed interfaces so a Sonnet session never needs to explore other packages to learn a shape.")
o.append("4. **Deterministic before generative.** Generators, lexicons, policy and planners are pure code; tests run in LLM replay mode, so CI and sessions spend no model tokens on the product's own AI routes.")
o.append("5. **Targeted test runs.** Sessions run the tests for the package they changed and the failing tests while fixing; the full suite runs in CI.")
o.append("6. **One item per session.** Small sessions keep context short; a session that finishes early may take another START_NOW item in the same collision group.")
o.append("7. **Escalate, don't thrash.** If a Sonnet session fails the same acceptance check twice, it stops and files a note for an Opus session instead of looping.\n")
o.append("## 5. Session estimate\n")
SES={"S":1,"M":1,"L":2,"XL":3}
op=0; so=0; rvn=0; fa=0
for i in I:
    n=SES[i['size']]
    if i['model']=='O': op+=n
    elif i['model']=='F': fa+=n
    elif i['model']=='OS': op+=1; so+=n
    else: so+=n
    if i['review'] and i['model'] not in ('O','F'): rvn+=1
o.append(f"Rough count, assuming S/M = 1 session, L = 2, XL = 3, and one short Opus design session per design→impl item: **about {op} Opus 5.5 sessions, {so} Sonnet 5.5 sessions, {fa} Fable 5.2 sessions, and {rvn} short Opus 5.5 reviews.** [Estimate]\n")
o.append("## 6. Per-item assignment\n")
for w in WAVES:
    o.append(f"\n### {WAVES[w]}\n")
    o.append("| ID | Title | Model | Size | Priority | Why |")
    o.append("|---|---|---|---|---|---|")
    for i in [x for x in I if x['wave']==w]:
        o.append(f"| {i['id']} | {i['title']} | {model_label(i)} | {i['size']} | {i['pri']} | {i['why']} |")
open(OUT+'09_MODEL_EXECUTION_PLAN.md','w').write("\n".join(o))
# ---------- 10 dispatch ----------
o=[]
o.append("# 10 — Session dispatch\n")
o.append("Computed from the dependency graph in doc 08. Nothing has landed yet, so the dispatch is given as **rounds**: every item in a round can run in parallel cloud sessions once every item in earlier rounds that it depends on has merged. Items also wait for any open decision they name (doc 03).\n")
o.append("## 0. Before round 1\n")
o.append("All product and platform decisions were answered on 2026-12-19 (doc 03) and recorded as ADRs in docs/adr by T-001, including the two engineering picks it owned: WorkOS AuthKit for auth (ADR-0006) and Amazon Transcribe for speech-to-text (ADR-0019, D-21). No item is blocked by an open decision. Round 1 starts as soon as the private repo `coleseph/autopilot` exists and is attached: T-001 (ADRs), T-002 (scaffold), T-005 (threat model) and T-007 (fixtures).\n")
maxl=max(layer.values())
o.append("## 1. Rounds\n")
o.append("| Round | Items (parallel) | Opus 5.5 | design→impl | Sonnet 5.5 | Fable 5.2 | Decisions that must be answered first |")
o.append("|---|---|---|---|---|---|---|")
for r in range(1,maxl+1):
    its=[i for i in I if layer[i['id']]==r]; c=collections.Counter(i['model'] for i in its)
    decs=sorted(set(d for i in its for d in i['dec']))
    o.append(f"| {r} | {', '.join(i['id'] for i in its)} | {c['O']} | {c['OS']} | {c['S']} | {c['F']} | {', '.join(decs) or '—'} |")
o.append(f"\nPeak parallelism is round {max(range(1,maxl+1),key=lambda r:sum(1 for i in I if layer[i['id']]==r))} with {max(sum(1 for i in I if layer[i['id']]==r) for r in range(1,maxl+1))} items. Sizing the runner pool at 6–8 concurrent sessions keeps every round moving without starving reviews.\n")
o.append("## 2. Round detail\n")
for r in range(1,maxl+1):
    o.append(f"\n### Round {r}\n")
    o.append("| ID | Title | Model | Size | Depends on | Collision group | Decisions |")
    o.append("|---|---|---|---|---|---|---|")
    for i in [x for x in I if layer[x['id']]==r]:
        o.append(f"| {i['id']} | {i['title']} | {model_label(i)} | {i['size']} | {', '.join(i['deps']) or '—'} | `{i['hot']}` | {', '.join(i['dec']) or '—'} |")
o.append("\n## 3. Collision groups (serialize merges)\n")
o.append("Items that touch the same hot area must not edit it concurrently. Two sessions in the same group coordinate by merge order (lower ID first unless a dependency says otherwise).\n")
groups=collections.defaultdict(list)
for i in I:
    groups[i['hot']].append(i['id'])
o.append("| Hot area | Items |")
o.append("|---|---|")
for g,ids in sorted(groups.items()):
    o.append(f"| `{g}` | {', '.join(ids)} |")
o.append("\nShared-schema rule: every item that adds tables does so in its own schema module file and its own migration; migrations are timestamped; a session rebases and regenerates its migration if another landed first. Any item touching `packages/db` announces its migration in the PR title.\n")
o.append("## 4. Per-item working protocol\n")
o.append("1. Pick an item whose round is open, whose dependencies are merged (check `git log`), whose decisions have ADRs, and that no open PR already holds.\n2. State the item and why before writing code.\n3. Read: CLAUDE.md → item block → cited ADRs/design artifact → files it names.\n4. For design→impl items: if `docs/design/T-xxx.md` is missing, you are the Opus design session; write it and stop. If it exists, implement against it.\n5. Write tests from the acceptance criteria first, then code.\n6. Run the package's tests and `pnpm verify`; open a PR titled `T-xxx: <title>` with the acceptance checklist ticked.\n7. If the item touches an invariant carrier (doc 09 §3), request the Opus review.\n8. If the code contradicts the item block, stop and report instead of improvising.\n")
o.append("## 5. Paste-ready session prompt\n")
o.append("```text\nYou are a {MODEL} implementation session on Autopilot (repo coleseph/autopilot).\n\nRead, in order: CLAUDE.md; docs/plan/10_SESSION_DISPATCH.md §4; your item's block in docs/plan/08_IMPLEMENTATION_ROADMAP.md; the ADRs in docs/adr and any docs/design/T-xxx.md it cites; then the code it names. Do not read the rest of the plan unless the block points you there.\n\nYour item: {T-xxx}. Confirm its dependencies are merged (git log) and no open PR holds it. If it is an 'Opus design -> Sonnet impl' item and docs/design/{T-xxx}.md does not exist, you are the design session: write the design artifact (types, interfaces, edge cases, pending test names) and open a PR with only that.\n\nDefinition of done: the block's acceptance criteria and tests, plus docs/plan/06_ENGINEERING_STANDARDS.md §6. Security rules in docs/plan/05_SECURITY_MODEL.md are binding. Never submit to a real employer, never touch a CAPTCHA or bot challenge, never call a model SDK outside packages/llm-gateway, never write applications.state outside the state machine, never add a user table without RLS.\n\nStage files by explicit path. Commit as 'T-xxx: summary'. Open a PR; request an Opus review if you touched an invariant carrier. If the code contradicts the block, stop and report.\n```\n")
open(OUT+'10_SESSION_DISPATCH.md','w').write("\n".join(o))
import json; json.dump([dict(i, round=layer[i['id']]) for i in I], open(OUT+'items.json','w'), indent=1)
print(len(I),cnt,crit, maxl, {r:sum(1 for i in I if layer[i['id']]==r) for r in range(1,maxl+1)}, op, so, rvn)
