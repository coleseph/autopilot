"""Hit lists for all remaining work: W11, unfinished W10 and unfinished W9. Writes 20_W11_RUNNER_HIT_LISTS.md.
usage: python3 -B lanes_w11.py [--sim]   (--sim also prints when each task would start and end)

The lanes are chosen by hand, one subject per lane, because most of this work continues half-built items.
The script refuses to write when an item is missing or listed twice, when a lane's model does not match an
item's, or when a lane puts an item before something it depends on in the same lane."""
import os, sys, json
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from items import I
PHONE = json.load(open(os.path.join(HERE, '..', 'mobile', 'items.json')))
byid = {i['id']: i for i in I + PHONE}
SIZE = {"S": 1, "M": 2, "L": 3, "XL": 5}
# On main in full, checked against the pull requests on 2026-12-30. Anything else a task depends on shows as "waits on".
DONE = {i['id'] for i in I if i['wave'] < 10} | {"T-952", "T-953", "T-954", "T-955", "T-956", "T-958", "T-959", "T-965"}
# Left out on purpose, with the reason; shown in the doc.
PARKED = {"T-933": "parts 1b (Google transaction reports) and 2b (the native link module), parked on 12-26 so that W10 goes first. Links to buy on Android stay switched off until 1b is on main, and Google's enrolment needs cole. The phone launch (T-943) does not need them"}
DONE |= {i['id'] for i in PHONE} - set(PARKED) - {"T-914", "T-917", "T-925", "T-924", "T-928", "T-935", "T-937", "T-938", "T-939", "T-941", "T-942", "T-943"}
# Phone screens wait for the web change they copy; the mobile blocks do not list it.
EXTRA = {"T-917": ["T-852"], "T-925": ["T-853", "T-924"], "T-943": ["T-924", "T-925", "T-928", "T-935"]}
# What is left of a half-built item, in size units (S=1, M=2, L=3, XL=5).
LEFT = {"T-950": 1, "T-951": 1, "T-966": 1, "T-961": 2, "T-968": 2, "T-969": 2, "T-914": 1, "T-939": 1, "T-924": 1, "T-928": 1, "T-935": 1}
# (task, what is left). An empty note means the whole item. L1 and O7 also take the W12 items (doc 22).
LANES = {
 "O4": ("O", "Crawler: schedule and size, then extension sending", [
  ("T-950", "land #822 (part 4; conflicts with main). Part 5 waits for the first deploy"),
  ("T-823", ""), ("T-821", ""), ("T-832", ""),
  ("T-957", "all three parts of the design")]),
 "O5": ("O", "Crawler: storing and processing, then the W10 system tests", [
  ("T-822", ""), ("T-824", ""), ("T-826", ""), ("T-831", ""), ("T-827", ""), ("T-978", "")]),
 "O6": ("O", "Merge path, events design, in-app sending, final exit gate", [
  ("T-861", ""), ("T-835", ""), ("T-969", "parts 2 to 4 of the design"), ("T-859", "")]),
 "O7": ("O", "Honest experience, designs, landing page (Opus part), phone gates", [
  ("T-844", ""), ("T-828-design", "`docs/design/T-828.md` only"), ("T-848-design", "`docs/design/T-848.md` only"), ("T-941", ""), ("T-943", "")]),
 "S9": ("S", "Crawler: sources and growth", [
  ("T-833", "all of it, and the `nightly-flake` run, cut off by its 30 minute limit since 12-27"), ("T-951", "land #819 (conflicts with main; needs a fresh review)"), ("T-830", ""), ("T-829", ""),
  ("T-825", ""), ("T-971", "all four parts of the design"), ("T-972", "")]),
 "S10": ("S", "Job card, job database health, operators", [
  ("T-852", ""), ("T-862", ""), ("T-855", ""), ("T-828", "build, after its design"), ("T-834", ""), ("T-860", ""),
  ("T-854", ""), ("T-973", "")]),
 "S11": ("S", "Job search and the job board", [
  ("T-961", "parts 2 to 4"), ("T-962", ""), ("T-963", ""), ("T-964", "all four parts of the design"),
  ("T-977", "all parts of the design")]),
 "S12": ("S", "Employers: verify, post, receive", [
  ("T-966", "the rest of part 2 (2b), then parts 3 and 4"), ("T-968", "parts 3 to 5"), ("T-970", ""), ("T-967", ""),
  ("T-858", ""), ("T-974", "all parts of the design")]),
 "S13": ("S", "Visibility, and events for hosts", [
  ("T-975", "land #820 (part 1; conflicts with main), then parts 2 to 4"), ("T-836", ""),
  ("T-976", "all six parts, as amended by T-835"), ("T-843", ""), ("T-839", "")]),
 "S14": ("S", "Interview calendar, and events for candidates", [
  ("T-847", ""), ("T-837", ""), ("T-840", ""), ("T-849", ""), ("T-838", ""), ("T-841", "")]),
 "S15": ("S", "Interview preparation", [
  ("T-845", ""), ("T-851", ""), ("T-846", ""), ("T-848", "build, after its design"), ("T-850", "")]),
 "S16": ("S", "Phone app, and what was sent", [
  ("T-914", "land #738 (part 2)"), ("T-939", "land #661, then #737 (stacked on it)"), ("T-924", "the phone consent screen (`settings/privacy`). Also check the two open T-910 parity rows (sign in, sign out): add the status file if the screen is built, or say what is missing"),
  ("T-935", "part 3, the notification settings screen"), ("T-928", "part 3, the practice screen"), ("T-917", ""), ("T-938", ""),
  ("T-960", ""), ("T-842", ""), ("T-925", ""), ("T-937", ""), ("T-942", "")]),
 "L1": ("S", "Landing page and first run", [("T-857", ""), ("T-853", ""), ("T-856", "")]),
}
base = lambda t: t.replace("-design", "")
where = {}
for lane, (m, _, tasks) in LANES.items():
    for n, (t, _) in enumerate(tasks):
        assert base(t) in byid, t
        assert t not in where, f"{t} is listed twice"
        where[t] = (lane, n)
        need = byid[t]['model'] if t in byid else None
        # T-950 and T-969 have their design; Opus finishes them (T-969's design asks for it, T-950 is the base of O4's list).
        assert need is None or (need == "O") == (m == "O") or t in ("T-950", "T-969"), f"{t} needs {need}, {lane} runs {m}"
missing = [i['id'] for i in I if i['wave'] in (10, 11) and i['id'] not in where and i['id'] not in DONE]
missing += [i['id'] for i in PHONE if i['id'] not in where and i['id'] not in DONE and i['id'] not in PARKED]
assert not missing, f"not in a lane: {missing}"
def waits(t):
    if t.endswith("-design"): return []
    return [d for d in dict.fromkeys(byid[t]['deps'] + EXTRA.get(t, []) + ([t + "-design"] if t + "-design" in where else [])) if d not in DONE and d not in PARKED]
for t, (lane, n) in where.items():
    for d in waits(t):
        assert d in where, (t, d)
        assert where[d][0] != lane or where[d][1] < n, f"{lane}: {t} comes before {d}"
units = lambda t: 1 if t.endswith("-design") else LEFT.get(t, SIZE[byid[t]['size']])
def simulate(groups):
    """Each group of lanes shares one runner, which takes its first ready task. Returns the finish time and the starts."""
    left = {k: [t for l in g for t, _ in LANES[l][2]] for k, g in groups.items()}
    free, done, start, now = {k: 0 for k in groups}, {}, {}, 0
    while any(left.values()):
        for k in left:
            if free[k] > now: continue
            t = next((t for t in left[k] if all(done.get(d, 1e9) <= now for d in waits(t))), None)
            if t: left[k].remove(t); start[t] = now; free[k] = done[t] = now + units(t)
        now += 1
        assert now < 500, left
    return max(done.values()), start
finish, start = simulate({l: [l] for l in LANES})
# The same work with seven builders, to show what the extra lanes buy.
seven, _ = simulate({"a": ["O4", "O5"], "b": ["O6", "O7"], "c": ["S9", "S10"], "d": ["S11", "S16"], "e": ["S12", "S13"], "f": ["S14", "S15"], "g": ["L1"]})
chain = {}
def longest(t):
    if t not in chain: chain[t] = units(t) + max([longest(u) for u in where if t in waits(u)], default=0)
    return chain[t]
floor_ = max(map(longest, where))
path, t = [], max(where, key=longest)
while t: path.append(t); t = max([u for u in where if t in waits(u)], key=longest, default=None)
total = sum(map(units, where)); nl = len(LANES)
MODEL = {"O": "Opus 5.5", "S": "Sonnet 5.5"}
o = ["# 20 — Runner hit lists (W11, and what is left of W9 and W10)\n",
 "Generated by `tools/lanes_w11.py`; do not edit by hand. Covers every W11 item (doc 19 has the findings) and the W9 and W10 items that are not finished. The W12 items (landing page and first run) are listed in doc 22 and belong to lanes L1 (Sonnet) and O7 (Opus). These lists replace the ones in docs 11, 13, 15 and 18 and in the mobile dispatch.\n",
 f"**Runners.** On 2026-12-30 cole moved the build from Fable back to Opus 5.5 and Sonnet 5.5. No Fable lane had pushed any work, so nothing is finished on Fable. There are **{nl} builders** (Opus: O4 to O7; Sonnet: S9 to S16 and L1) and **3 watchers and reviewers** (W1 on Sonnet, W2 and W3 on Opus). The numbers continue the old ones so that no name means two lanes.\n",
 "The protocol and merge rule in doc 11 and `docs/runbooks/merge-queue.md` apply, with these changes:\n",
 "- **W1** watches the lanes every 20 minutes and posts the status line. It reviews nothing. **W2** gives the first verdict on every pull request that needs one: `Watchdog Opus review: APPROVED at <sha>`, the text the queue reads, with the line `Test changes: approved` when the test lock holds something. **W3** gives the second verdict on odd-numbered ones (`Second Opus review: APPROVED at <sha>`). Nobody reviews their own work, and a request for changes is lifted only by the reviewer who made it. When a green pull request has waited more than an hour for a verdict, W1 asks the coordinator for a second W2, and the two split even and odd numbers.",
 "- **Keep threads short.** Most of a long thread's cost is reading its own history again. A builder that has landed about five tasks, and W1, W2 and W3 once a day, write their state to project memory and ask the coordinator for a fresh thread with the same start prompt.",
 "- A `T-xxx-design` task writes only `docs/design/T-xxx.md`; the build waits until it is on main. T-835 is the design for T-836 to T-843, so those need no design of their own. Other W10 items have their design already, and its review conditions bind.",
 "- An L or XL item without a design starts with a short `docs/design/T-xxx.md` in its own pull request, unless its block says otherwise.",
 "- **Do not wait idle.** When nothing on your list is ready, take the first ready task on another list of the same model that nobody has started. Claim it with a draft pull request titled `T-xxx: ...` before you write code; the lowest pull request number wins.",
 "- If a Sonnet lane fails the same acceptance check twice, it posts `ESCALATE T-xxx` and W1 passes the task to an Opus lane.\n",
 "## Why this many runners\n",
 f"What is left adds up to {total} size units (S=1, M=2, L=3, XL=5) in {len(where)} tasks, without W12. The longest chain that has to be built one after the other is {floor_} units: {' → '.join(path)}. No number of runners finishes sooner than that. With these {nl} lanes, each keeping to its own list, the plan simulates to {finish} units; with the same lists shared by seven builders it is {seven} (`lanes_w11.py`).\n",
 "- More builders would add cost and collisions on the same files, not speed. The simulation counts building time only; it leaves out review and CI waits.",
 "- **The usage limit is the other ceiling.** From 12-19 to 12-27, eleven lanes and two reviewers used the whole weekly allowance. More lanes spend the same allowance sooner; they do not make it larger. So the added lanes run on Sonnet, the stall check moved from Opus to Sonnet, and threads are kept short.",
 f"- That makes {nl + 3} runners. The {20 - nl - 3} places left under cole's limit of 20 are for the specialist roles proposed separately.",
 "- **When the allowance is nearly used up,** stop lanes in this order: S16, S15, S14, S13, L1, S11, O7, S12, S10, O6. Keep O4, O5, S9, W2 and W3 to the end: the crawler comes first.\n",
 "## Order at a glance\n",
 "- **First, before anything adds more boards:** T-833, T-822, T-823, T-821, then T-832 as proof. T-971 to T-973 wait for T-821 to T-823.",
 "- **First in the merge path:** T-861, so the other lanes stop colliding on generated files.",
 "- **First in events:** the T-835 design. T-976 is built only after it.",
 "- **Exit gates:** T-832 for the crawler, T-978 for W10, T-943 for the phone app, T-859 for this wave.",
 "- **Needs cole:** the first AWS deploy (`docs/runbooks/infra.md`). Until then no real job is loaded; every item here is built and proven against the rehearsal. The draft #562 (CO-28) also waits for it.\n",
 "## Parked\n",
 *[f"- **{t}** {byid[t]['title']}: {why}." for t, why in PARKED.items()], "",
 "## Files that several lanes touch\n",
 "Before editing one of these, look for an open pull request on it. If there is one, take another ready task first.\n",
 "| Files | Lanes | Order |", "|---|---|---|",
 "| `packages/sources/src/core`, `packages/sources/src/ats` | O4, O5, S9, S10 | T-822, then T-823 and T-821, then T-830 and T-825, then T-973 |",
 "| `packages/db/src/schema/discovery.ts`, `packages/db/src/discovery.ts` | O4, O5, S9 | T-822, T-821, T-826, T-827; T-830 between two of them |",
 "| `apps/web/src/app/(app)/jobs` | S10, S11 | T-852, T-855, then T-962 |",
 "| `apps/employer`, `apps/api/src/employer` | S11, S12, S13, S14 | S12 leads; one open pull request per screen |",
 "| `apps/web/src/app/(app)/events` | S13, S14 | T-837, T-840, then T-976 part 4 |",
 "| `apps/web/src/app/(app)/interviews`, `packages/core/src/coach` | S14, S15, O7 | T-844, T-845, T-846; T-847 and T-849 stay in the interview list and detail |",
 "| `apps/web/src/app/(app)/onboarding`, `apps/web/src/app/(public)` | L1, S10, S11 | L1 leads; T-854 after T-853; T-964 adds its own routes |",
 "| `apps/admin` | S10, S12, S13 | one screen each |\n",
 "## Hit lists\n"]
for lane, (m, subject, tasks) in LANES.items():
    o += [f"\n### {lane} — {subject} ({MODEL[m]}, {len(tasks)} tasks, load {sum(units(t) for t, _ in tasks)})\n"]
    if lane == "L1": o += ["Doc 22 lists the W12 items for this lane. Where it changes T-857 or T-853, doc 22 wins.\n"]
    if lane == "O7": o += ["Doc 22 adds the Opus tasks of W12 to this lane. T-864-design and then T-863 come right after T-844, because L1 waits for them.\n"]
    o += ["| # | Task | Title | What is left | Size | Priority | Waits on |", "|---|---|---|---|---|---|---|"]
    for n, (t, note) in enumerate(tasks, 1):
        it = byid[base(t)]; w = [f"{d} ({where[d][0]})" if where[d][0] != lane else d for d in waits(t)]
        title = ("DESIGN: " if t != base(t) else "") + it['title']
        o.append(f"| {n} | {t} | {title} | {note or 'all of it'} | {'S' if t != base(t) else it['size']} | {it['pri']} | {', '.join(w) or '—'} |")
PROMPT = "You are build lane {LANE} ({MODEL}) on Autopilot (repo coleseph/autopilot). Read CLAUDE.md, then docs/plan/20_W11_RUNNER_HIT_LISTS.md (your list and the rules above it), the runner protocol and merge rule in docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, and project memory for your items. Work your list from top to bottom; when a task waits on another lane, take your next ready one and come back. For each task read its block in docs/plan/08_IMPLEMENTATION_ROADMAP.md (T-9xx phone items: docs/plan/mobile/04_ROADMAP.md; W12 items: doc 22), its findings in docs/plan/19_AUDIT_3_FINDINGS.md, its docs/design file with the review conditions, and the code. The code is the truth: if it contradicts the block, say so and stop on that task. Write the failing test first for every bug. Land each pull request with `pnpm merge:prep --queue` and go on to the next task without waiting for anyone."
REVIEW = {
 "W1": ("S", "Watch build lanes as W1", "You are W1, the watchdog of the Autopilot build (repo coleseph/autopilot), on Sonnet 5.5. You coordinate; you review nothing and write no feature code. Read CLAUDE.md, docs/plan/20_W11_RUNNER_HIT_LISTS.md, the watchdog section of docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, and project memory runner-watchdog.md. Every 20 minutes, with a scheduled reminder, look only at what changed since your last check: open pull requests, commits on main, and the newest lines of each lane's thread. Nudge a lane that is silent for 45 minutes once, then ask the coordinator to restart it. Pass escalated tasks to an Opus lane. Tell W2 or W3 about a green pull request that waits for a verdict. Post one status line: runners active, items merged, items left. Once a day write your state to project memory and ask the coordinator for a fresh thread with this prompt."),
 "W2": ("O", "Review runner PRs as W2", "You are reviewer W2 on Autopilot (repo coleseph/autopilot), on Opus 5.5. You review and write no feature code. Read CLAUDE.md, docs/plan/20_W11_RUNNER_HIT_LISTS.md, the merge rule in docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, docs/plan/09_MODEL_EXECUTION_PLAN.md section 3, and project memory watchdog-review-rules.md and merge-queue.md. Give the first verdict on every pull request that is marked for Opus review in doc 08, touches an invariant carrier or is held by the test lock, at each new head, oldest first: a comment that starts `Watchdog Opus review: APPROVED at <sha>` or `Watchdog Opus review: changes requested at <sha>` with reasons. #819, #820 and #822 need a fresh review once their lanes push. Check for new ones every 15 minutes with a scheduled reminder. Judge each one on its diff, its item block and its design file. Once a day write open conditions to project memory and ask the coordinator for a fresh thread with this prompt."),
}
o += ["\n## Paste-ready start prompts\n", "Builders (fill in the lane and its model):\n", "```text", PROMPT, "```\n"]
for k, (_, _, p) in REVIEW.items(): o += [f"{k}:\n", "```text", p, "```\n"]
o += ["W3 is the running second reviewer (`Review runner PRs as second reviewer`): it posts the second verdict on odd-numbered pull requests.\n"]
open(os.path.join(HERE, '..', '20_W11_RUNNER_HIT_LISTS.md'), 'w').write("\n".join(o))
print(f"{len(where)} tasks, {total} units, longest chain {floor_}, simulated finish {finish}, with seven builders {seven}")
if "--sim" in sys.argv:
    for lane, (_, _, tasks) in LANES.items(): print(lane, ' '.join(f"{t}@{start[t]}-{start[t]+units(t)}" for t, _ in tasks))
if "--prompts" in sys.argv:
    for lane, (m, _, _) in LANES.items(): print(f"\n## Run build lane {lane} (model: {MODEL[m].split()[0].lower()})\n\n" + PROMPT.replace("{LANE}", lane).replace("{MODEL}", MODEL[m]))
    for _, (m, title, p) in REVIEW.items(): print(f"\n## {title} (model: {MODEL[m].split()[0].lower()})\n\n" + p)
