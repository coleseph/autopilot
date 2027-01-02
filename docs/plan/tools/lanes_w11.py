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
DONE = {i['id'] for i in I if i['wave'] < 10} | {"T-952", "T-954", "T-955", "T-958", "T-965"}
# Left out on purpose, with the reason; shown in the doc.
PARKED = {"T-933": "parts 1b (Google transaction reports) and 2b (the native link module), parked on 12-26 so that W10 goes first. Links to buy on Android stay switched off until 1b is on main, and Google's enrolment needs cole. The phone launch (T-943) does not need them"}
DONE |= {i['id'] for i in PHONE} - set(PARKED) - {"T-914", "T-917", "T-925", "T-924", "T-928", "T-935", "T-937", "T-938", "T-939", "T-941", "T-942", "T-943"}
# Phone screens wait for the web change they copy; the mobile blocks do not list it.
# T-836 and T-976 wait for the core migration in T-837 part 1 (docs/design/T-835.md section 8).
EXTRA = {"T-836": ["T-837"], "T-976": ["T-837"], "T-917": ["T-852"], "T-925": ["T-853", "T-924"], "T-943": ["T-924", "T-925", "T-928", "T-935"]}
# Half-built, but nothing waits for the part that is left (T-953 part 2d is an alarm; T-957 already calls T-959's switch).
TAIL = {"T-953", "T-959"}
# What is left of a half-built item, in size units (S=1, M=2, L=3, XL=5).
LEFT = {"T-950": 1, "T-953": 1, "T-956": 3, "T-959": 1, "T-951": 1, "T-966": 1, "T-961": 2, "T-968": 2, "T-969": 2, "T-914": 1, "T-939": 1, "T-924": 1, "T-928": 1, "T-935": 1}
# (task, what is left). An empty note means the whole item. L1 and O7 also take the W12 items (doc 22).
LANES = {
 "O4": ("F", "Crawler first, then extension sending and exit gates", [
  ("T-950", "land #822 (part 4; conflicts with main). Part 5 waits for the first deploy"),
  ("T-822", ""), ("T-823", ""), ("T-821", ""), ("T-832", ""),
  ("T-956", "the rest of part 3b (the confirm-mapping action and the `answers_needed` item), then parts 4 and 5 (project memory ask-once-build.md)"),
  ("T-826", ""), ("T-831", ""), ("T-886", "right after T-831 (#914) is on main"),
  ("T-1010", "small; right after T-956, before anything sends by itself"), ("T-759", "its network part must be on main before the first production deploy"), ("T-1011", ""), ("T-1022", "part 1 before any watched run of the cloud pilot; Security reads each part"), ("T-1024", "the design first; before the cloud pilot on Lever and Ashby, which Greenhouse does not wait for"), ("T-957", "side by side with T-759 (cole, 2026-12-31), in another lane where there is one; all three parts of the design"), ("T-959", "part 3: the pilot runbook, `gate.ts routes`, the admin read views and an alarm for a hold that lasts past a day (project memory send-routes-pilot.md)"), ("T-827", ""), ("T-978", ""), ("T-859", "")]),
 "O7": ("O", "Merge path, job processing, designs, landing page (Opus part), phone gates", [
  ("T-890", ""), ("T-861", ""), ("T-887", "right away: every lane waits for the test machines"), ("T-824", ""), ("T-889", "small; before the first real application through the extension"), ("T-835", ""), ("T-844", ""), ("T-969", "parts 2 to 4 of the design"),
  ("T-828-design", "`docs/design/T-828.md` only"), ("T-848-design", "`docs/design/T-848.md` only"), ("T-994-design", "`docs/design/T-994.md` only"), ("T-993-design", "`docs/design/T-993.md` only, after the beta"), ("T-979-design", "`docs/design/T-979.md` only"), ("T-980-design", "`docs/design/T-980.md` only"), ("T-1013", "first of the designs: `docs/design/T-1013.md`; Security and the Architect agree before the build"), ("T-1014", "right after its design is agreed; the real mail domain waits for cole"), ("T-983-design", "`docs/design/T-983.md` only; Security agrees before the build"), ("T-749-design", "`docs/design/T-749.md` only"), ("T-746-design", "`docs/design/T-746.md` only"), ("T-747-design", "`docs/design/T-747.md` only"), ("T-751-design", "`docs/design/T-751.md` only, last"), ("T-754", "the design for all six systems first, then the build"), ("T-756", "after a lawyer's yes for Workday; its design first"), ("T-941", ""), ("T-943", ""), ("T-1012", "after the launch, not before 2027-03-24, and after a lawyer's yes")]),
 "S9": ("S", "Crawler: sources, growth and health", [
  ("T-891", ""), ("T-892", ""),
  ("T-833", "all of it, and the `nightly-flake` run, cut off by its 30 minute limit since 12-27"),
  ("T-893", "all of it; the domutils advisories fail every pull request from about 2027-01-21"),
  ("T-989", "first: a new person cannot finish the first steps without it"), ("T-990", "build only; cole or an operator starts the live run"), ("T-755", ""), ("T-757", "each part after a lawyer's yes for that system"),
  ("T-951", "land #819 (conflicts with main; needs a fresh review)"), ("T-894", "before anyone but cole can sign up"), ("T-830", "its last part, work type in matching, after T-869 is on main"), ("T-829", ""), ("T-825", ""),
  ("T-828", "build, after its design"), ("T-834", ""), ("T-1023", "small"), ("T-971", "all four parts of the design"), ("T-862", ""), ("T-953", "part 2d: the 14-day open-task alarm and the host check on the watcher's writers"), ("T-860", ""),
  ("T-854", ""), ("T-972", ""), ("T-973", "")]),
 "S10": ("S", "Job search and job board, then the phone app", [
  ("T-961", "parts 2 to 4"), ("T-852", ""), ("T-914", "land #738 (part 2)"), ("T-939", "land #661 (refresh both native locks on current main first), then #737 (stacked on it; upload to prod only)"),
  ("T-962", ""), ("T-998", "after #820 is on main, and before the extension sends by itself"), ("T-917", ""),
  ("T-924", "the phone consent screen (`settings/privacy`). Also check the two open T-910 parity rows (sign in, sign out): add the status file if the screen is built, or say what is missing. Same for the open T-905 and T-910 entries in `docs/plan/trace-reasons.json`, which lapse on 12-31"),
  ("T-935", "part 3, the notification settings screen"), ("T-928", "part 3, the practice screen"), ("T-964", "all four parts of the design"),
  ("T-963", ""), ("T-1018", "small; before the launch gate is read again"), ("T-1021", "small; before the cloud pilot, because a person who sends by hand has no way to say so"), ("T-1015", "after T-1014"), ("T-1017", "after T-1014"), ("T-1016", "after T-1015"), ("T-984", ""), ("T-753", ""), ("T-758", ""), ("T-855", ""), ("T-992", ""), ("T-743", ""), ("T-979", "build, after its design"), ("T-980", "build, after its design"), ("T-981", ""), ("T-982", ""), ("T-983", "build, after its design and Security's agreement"), ("T-938", ""), ("T-960", ""), ("T-925", ""), ("T-937", ""), ("T-942", ""), ("T-742", "after the launch, not before 2027-03-24"), ("T-752", "after the launch, not before 2027-03-24"), ("T-1020", "after the launch, not before 2027-03-24")]),
 "S11": ("S", "Interview preparation, and events for candidates", [
  ("T-847", ""), ("T-845", ""), ("T-837", ""), ("T-846", ""), ("T-840", ""), ("T-848", "build, after its design"), ("T-838", ""),
  ("T-849", ""), ("T-851", ""), ("T-850", ""), ("T-842", ""), ("T-841", ""), ("T-748", ""), ("T-747", "build, after its design; the LinkedIn app needs the final name"), ("T-751", "build, after its design; ends with the switch off")]),
 "S12": ("S", "Employers, visibility, and events for hosts", [
  ("T-966", "the rest of part 2 (2b), then parts 3 and 4"), ("T-968", "parts 3 to 5"),
  ("T-975", "land #820 (part 1; conflicts with main), then parts 2 to 4"), ("T-970", ""),
  ("T-976", "all six parts, as amended by T-835; can start once part 1 of T-837, the core migration, is on main"), ("T-836", "can start once part 1 of T-837, the core migration, is on main"), ("T-967", ""), ("T-858", ""), ("T-843", ""), ("T-839", ""),
  ("T-974", "all parts of the design"), ("T-977", "all parts of the design"), ("T-993", "build, after its design and after the beta")]),
 "L1": ("S", "Landing page and first run", [("T-991", "first: nobody outside may sign up before it is built"), ("T-857", ""), ("T-853", ""), ("T-856", ""), ("T-745", "before T-870, the first application"), ("T-1019", "before the launch, after T-868; design in docs/design/T-1019.md"), ("T-741", ""), ("T-740", "before automatic sending opens to users"), ("T-994", "build, after its design"), ("T-995", ""), ("T-996", ""), ("T-749", "build, after its design and before T-750"), ("T-750", ""), ("T-746", "build, after its design")]),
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
        assert need is None or (need == "O") == (m in "FO") or t in ("T-950", "T-969"), f"{t} needs {need}, {lane} runs {m}"
missing = [i['id'] for i in I if i['wave'] in (10, 11) and i['id'] not in where and i['id'] not in DONE]
missing += [i['id'] for i in PHONE if i['id'] not in where and i['id'] not in DONE and i['id'] not in PARKED]
assert not missing, f"not in a lane: {missing}"
def waits(t):
    if t.endswith("-design"): return []
    return [d for d in dict.fromkeys(byid[t]['deps'] + EXTRA.get(t, []) + ([t + "-design"] if t + "-design" in where else [])) if d not in DONE | TAIL and d not in PARKED]
for t, (lane, n) in where.items():
    for d in waits(t):
        assert d in where, (t, d)
        assert where[d][0] != lane or where[d][1] < n, f"{lane}: {t} comes before {d}"
units = lambda t: 1 if t.endswith("-design") else LEFT.get(t, SIZE[byid[t]['size']])
def simulate():
    """Each lane takes the first ready task on its own list. Returns the finish time and the starts."""
    left = {k: [t for t, _ in LANES[k][2]] for k in LANES}
    free, done, start, now = {k: 0 for k in LANES}, {}, {}, 0
    while any(left.values()):
        for k in left:
            if free[k] > now: continue
            t = next((t for t in left[k] if all(done.get(d, 1e9) <= now for d in waits(t))), None)
            if t: left[k].remove(t); start[t] = now; free[k] = done[t] = now + units(t)
        now += 1
        assert now < 500, left
    return max(done.values()), start
finish, start = simulate()
chain = {}
def longest(t):
    if t not in chain: chain[t] = units(t) + max([longest(u) for u in where if t in waits(u)], default=0)
    return chain[t]
floor_ = max(map(longest, where))
path, t = [], max(where, key=longest)
while t: path.append(t); t = max([u for u in where if t in waits(u)], key=longest, default=None)
total = sum(map(units, where)); nl = len(LANES)
MODEL = {"F": "Fable 5.2", "O": "Opus 5.5", "S": "Sonnet 5.5"}
# What a Fable thread continues on when Fable runs out (cole, 2026-12-30: the work must not stop).
FALLBACK = {"F": "O"}
model = lambda m: MODEL[m] + (f", falls back to {MODEL[FALLBACK[m]]}" if m in FALLBACK else "")
start_on = lambda m: MODEL[m].split()[0].lower() + (f"; fallback: {MODEL[FALLBACK[m]].split()[0].lower()}" if m in FALLBACK else "")
o = ["# 20 — Runner hit lists (W11, and what is left of W9 and W10)\n",
 "Generated by `tools/lanes_w11.py`; do not edit by hand. Covers every W11 item (doc 19 has the findings) and the W9 and W10 items that are not finished. The W12 items (landing page and first run) are listed in doc 22 and belong to lanes L1 (Sonnet) and O7 (Opus). These lists replace the ones in docs 11, 13, 15 and 18 and in the mobile dispatch.\n",
 f"**Runners.** On 2026-12-30 cole moved the build from Fable back to Opus 5.5 and Sonnet 5.5, and set the total at 12 to 13 runners so that four specialist agents (Quality, Security and infrastructure, Architect, Product) have room. So: **{nl} builders** (Fable: O4; Opus: O7; Sonnet: S9 to S12 and L1), **2 reviewers** (W2 on Opus, W3 on Fable) and the 4 specialists. The same day cole put O4, W3 and the Architect on Fable 5.2, on the condition that their work goes on when Fable runs out (see the section on Fable below). No earlier Fable lane had pushed any work. The numbers continue the old ones so that no name means two lanes.\n",
 "The protocol and merge rule in doc 11 and `docs/runbooks/merge-queue.md` apply, with these changes:\n",
 "- **W2** gives the first verdict on every pull request that needs one: `Watchdog Opus review: APPROVED at <sha>`, the text the queue reads, with the line `Test changes: approved` when the test lock holds something. **W3** gives the second verdict on odd-numbered ones (`Second Opus review: APPROVED at <sha>`) and watches the lanes: every 20 minutes it looks at what changed, nudges a lane that is silent for 45 minutes once, then asks the coordinator to restart it, and posts one status line. Nobody reviews their own work, and a request for changes is lifted only by the reviewer who made it.",
 "- **Keep threads short.** Most of a long thread's cost is reading its own history again. A builder that has landed about five tasks, and W2 and W3 once a day, write their state to project memory and ask the coordinator for a fresh thread with the same start prompt.",
 "- **Sprints.** Since 2026-12-30 the build runs in weekly sprints. A lane's start prompt can end with a sprint order. Then that order wins over the list below, also when it names a task from another lane's list, and the lane stops when the order is done instead of pulling the next sprint's work. A sprint order changes only which tasks a lane does and in what order: \"waits on\", the item's model and the review rules still hold. W3 leaves a lane alone when it has reported its order done or is not in the sprint. The lists below stay the full backlog.",
 "- **New product features are cole's call.** Build what the item block says. An idea that adds or removes a feature or a product area, or changes a main screen or flow in a big way, goes to the coordinator for cole's approval before it becomes an item. Small fixes to screens are fine.",
 "- A `T-xxx-design` task writes only `docs/design/T-xxx.md`; the build waits until it is on main. T-835 is the design for T-836 to T-843, so those need no design of their own. Other W10 items have their design already, and its review conditions bind.",
 "- An L or XL item without a design starts with a short `docs/design/T-xxx.md` in its own pull request, unless its block says otherwise.",
 "- **Do not wait idle.** Without a sprint order, when nothing on your list is ready, take the first ready task on another list of the same model that nobody has started (O4 and O7 count as the same). Claim it with a draft pull request titled `T-xxx: ...` before you write code; the lowest pull request number wins.",
 "- If a Sonnet lane fails the same acceptance check twice, it posts `ESCALATE T-xxx` and W3 passes the task to an Opus lane.\n",
 "## Fable, and what happens when it runs out\n",
 "O4, W3 and the Architect run on Fable 5.2. Their fallback is Opus 5.5 for all three, because their work is design, invariant carriers and review; the parts that suit Sonnet go to Sonnet sub-agents either way.\n",
 "- **Fable is not extra allowance.** Up to half of the weekly limit may go to Fable, and what it uses also counts against the whole weekly limit ([Anthropic's plan page](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan), read 2026-12-30). So there are two cases, and the error text says which one it is.",
 "- **Only Fable has run out:** the coordinator starts the thread again on Opus with the same start prompt, straight away. The prompt names no state, so nothing in it changes. All Fable threads run out together, so once one is confirmed out of Fable, the coordinator moves every active Fable thread to Opus in the same step. Do not turn on paid usage credits to stay on Fable.",
 "- **The whole weekly limit has run out:** every model stops, so a fallback does not help. The stop order below keeps the crawler going longest; work resumes at the reset. W3's first pass after a reset checks that each lane in the sprint really came back, and that no retired lane did.",
 "- **Leave work so that another model can pick it up.** Push to a draft pull request after every step that works, and keep its description true: what is done, what is next, what was ruled out. W3 and the Architect write their open conditions to project memory after every run, not once a day.",
 "- **Who notices.** W3 checks the lanes in the sprint and W2 every 20 minutes. W2, which runs on Opus, checks W3 on every pass: when W3 has posted nothing for 45 minutes, W2 asks the coordinator to restart it on Opus. The Architect is quiet between its weekly runs, so W3 checks instead, the day after each scheduled run (Wednesdays), that the run left a result.",
 "- **Going back to Fable** happens only with the next fresh thread after the weekly reset, never in the middle of a task.\n",
 "## Handing parts to a sub-agent on another model\n",
 "cole asked for this on 2026-12-30, so lanes may start sub-agents for it. Items are not cut smaller: each extra pull request costs a review and about 17 minutes of CI. Instead a lane hands over a part inside its own item and lands one pull request.\n",
 "- **Why it saves.** Every step of a long thread reads its whole history again. A sub-agent starts with only its brief, and Sonnet costs a quarter of Fable and half of Opus for the same output. Estimate from list prices, not measured: a part of 40 steps costs about $3 in a Fable thread with 200,000 tokens of history, $2.30 in an Opus one, and about $1 with a Sonnet sub-agent, brief and check included. At about 5 steps nothing is saved.",
 "- **Hand to Sonnet** (O4, O7, Architect) when the part takes about 15 steps or more and its contract is already written: tests from a list of cases, fixtures, a screen or connector that copies an existing pattern, a mechanical change over many files, measuring runs.",
 "- **Hand up to Fable** (O7 and the Sonnet lanes) for one hard question with a short answer: a design to criticise, or a check that has failed twice, before posting `ESCALATE`. When Fable refuses because it has run out, ask an Opus sub-agent. The lane itself does not stop.",
 "- **Keep in the lane:** anything under about 10 steps, the design, edits to invariant carriers (doc 09 section 3), the last read of the whole diff, and the pull request. Reviewers read the whole diff themselves and hand over neither the reading nor the verdict.",
 "- **A sub-agent writes nothing to GitHub:** no push, comment, review, label or pull request. Every session posts from the same account, so the queue could not tell its words from a reviewer's.",
 "- **The brief** names the files, the contract, the tests that must pass and what not to touch, and asks for a reply under 200 words. It always lists the paths of doc 09 section 3 as off limits, tests inside them included, and repeats that nothing is written to GitHub. One sub-agent at a time in a lane, and a sub-agent starts none of its own. Before it commits, the lane checks the changed paths against that list, reads the diff and runs the tests; it answers for the code.",
 "- **Check that it pays.** After five tasks the lane adds one line to project memory: parts handed over, parts it had to redo. When more than one in four was redone, stop handing over that kind of part.\n",
 "## Why this many runners\n",
 f"What is left adds up to {total} size units (S=1, M=2, L=3, XL=5) in {len(where)} tasks, without W12. The longest chain that has to be built one after the other is {floor_} units: {' → '.join(path)}. With these {nl} lanes, each keeping to its own list, the plan simulates to {finish} units (`lanes_w11.py`). An earlier version with 13 builders came to 21, before the rest of T-953, T-956 and T-959 was added. The simulation counts building time only; it leaves out W12, reviews and CI waits.\n",
 "- Two builders on the larger models and five on Sonnet is the best split of seven: most of what is left is Sonnet work, and Sonnet costs about a third as much per lane.",
 "- **The usage limit is the other ceiling.** From 12-19 to 12-27, eleven lanes and two reviewers used the whole weekly allowance. Fewer lanes and short threads make it last longer.",
 "- **When the allowance is nearly used up,** stop lanes in this order: S11, L1, S12, S10, O7. Keep O4, S9, W2 and W3 to the end: the crawler comes first.\n",
 "## Order at a glance\n",
 "- **First, before anything adds more boards:** T-833, T-822, T-823, T-821, then T-832 as proof. T-971 to T-973 wait for T-821 to T-823.",
 "- **First in the merge path:** T-861, so the other lanes stop colliding on generated files.",
 "- **First in events:** the T-835 design. T-976 is built only after it.",
 "- **Exit gates:** T-832 for the crawler, T-978 for W10, T-943 for the phone app, T-859 for this wave.",
 "- **Before anything sends by itself:** T-956, because T-957 and T-969 both call its last check.",
 "- **Needs cole:** the first AWS deploy (`docs/runbooks/infra.md`). Until then no real job is loaded; every item here is built and proven against the rehearsal. The draft #562 (CO-28) also waits for it.\n",
 "## Parked\n",
 *[f"- **{t}** {byid[t]['title']}: {why}." for t, why in PARKED.items()], "",
 "## Files that several lanes touch\n",
 "Before editing one of these, look for an open pull request on it. If there is one, take another ready task first.\n",
 "| Files | Lanes | Order |", "|---|---|---|",
 "| `packages/sources/src/core`, `packages/sources/src/ats` | O4, S9 | T-822, T-823, T-821, then T-830 and T-825, then T-973 |",
 "| `packages/db/src/schema/discovery.ts`, `packages/db/src/discovery.ts` | O4, S9 | T-822, T-821, T-826, T-827; T-830 between two of them |",
 "| `apps/web/src/app/(app)/events` | S11, S12 | T-837, T-840, then T-976 part 4 |",
 "| `packages/core/src/coach` | O7, S11 | T-844, then T-846 |",
 "| `packages/core/src/delivery`, `apps/api/src/employer` | O7, S12 | T-968, T-969, then T-970 |",
 "| `apps/web/src/app/(app)/onboarding`, `apps/web/src/app/(public)` | L1, S9, S10 | L1 leads; T-854 after T-853; T-964 adds its own routes |\n",
 "## Hit lists\n"]
for lane, (m, subject, tasks) in LANES.items():
    o += [f"\n### {lane} — {subject} ({model(m)}; {len(tasks)} tasks, load {sum(units(t) for t, _ in tasks)})\n"]
    if lane == "L1": o += ["Doc 22 lists the W12 items for this lane. Where it changes T-857 or T-853, doc 22 wins.\n"]
    if lane == "O7": o += ["Doc 22 adds the Opus tasks of W12 to this lane. T-864-design and then T-863 come right after T-824, because L1 waits for them. Skip them until doc 22 is on main.\n"]
    o += ["| # | Task | Title | What is left | Size | Priority | Waits on |", "|---|---|---|---|---|---|---|"]
    for n, (t, note) in enumerate(tasks, 1):
        it = byid[base(t)]; w = [f"{d} ({where[d][0]})" if where[d][0] != lane else d for d in waits(t)]
        title = ("DESIGN: " if t != base(t) else "") + it['title']
        o.append(f"| {n} | {t} | {title} | {note or 'all of it'} | {'S' if t != base(t) else it['size']} | {it['pri']} | {', '.join(w) or '—'} |")
PROMPT = "You are build lane {LANE} ({MODEL}) on Autopilot (repo coleseph/autopilot). Read CLAUDE.md, then docs/plan/20_W11_RUNNER_HIT_LISTS.md (your list and the rules above it), the runner protocol and merge rule in docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, and project memory for your items. Work your list from top to bottom; when a task waits on another lane, take your next ready one and come back. For each task read its block in docs/plan/08_IMPLEMENTATION_ROADMAP.md (T-9xx phone items: docs/plan/mobile/04_ROADMAP.md; W12 items: doc 22), its findings in docs/plan/19_AUDIT_3_FINDINGS.md, its docs/design file with the review conditions, and the code. The code is the truth: if it contradicts the block, say so and stop on that task. Write the failing test first for every bug. Land each pull request with `pnpm merge:prep --queue` and go on to the next task without waiting for anyone. If a sprint order follows, do only those tasks, in that order, and report when they are done."
REVIEW = {
 "W2": ("O", "Review runner PRs as W2", "You are reviewer W2 on Autopilot (repo coleseph/autopilot), on Opus 5.5. You review and write no feature code. Read CLAUDE.md, docs/plan/20_W11_RUNNER_HIT_LISTS.md, the merge rule in docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, docs/plan/09_MODEL_EXECUTION_PLAN.md section 3, and project memory watchdog-review-rules.md and merge-queue.md. Give the first verdict on every pull request that is marked for Opus review in doc 08, touches an invariant carrier or is held by the test lock, at each new head, oldest first: a comment that starts `Watchdog Opus review: APPROVED at <sha>` or `Watchdog Opus review: changes requested at <sha>` with reasons. #819, #820 and #822 need a fresh review once their lanes push. Check for new ones every 15 minutes with a scheduled reminder. Judge each one on its diff, its item block and its design file. On each pass also check that W3 has posted in the last 45 minutes; if not, ask the coordinator to restart it on Opus with its prompt from doc 20. Once a day write open conditions to project memory and ask the coordinator for a fresh thread with this prompt."),
 "W3": ("F", "Review runner PRs as second reviewer", "You are reviewer W3 on Autopilot (repo coleseph/autopilot). You review and watch the lanes; you write no feature code. Read CLAUDE.md, docs/plan/20_W11_RUNNER_HIT_LISTS.md, the merge rule and watchdog section in docs/plan/11_RUNNER_HIT_LISTS.md, docs/runbooks/merge-queue.md, docs/plan/09_MODEL_EXECUTION_PLAN.md section 3, and project memory watchdog-review-rules.md, merge-queue.md and runner-watchdog.md. Every 20 minutes, with a scheduled reminder: (1) give the second verdict on each new head of every odd-numbered pull request (`Second Opus review: APPROVED at <sha>` or `Second Opus review: changes requested at <sha>` with reasons), judged on its diff, item block and design file; (2) look at what changed in the threads and pull requests of W2 and of the lanes in the sprint, nudge one that is silent for 45 minutes once, then ask the coordinator to restart it (a Fable thread that ran out of Fable goes on with Opus, see doc 20), and pass escalated tasks to an Opus lane; (3) post one status line: runners active, items merged, items left. Write open conditions to project memory after every pass that changes them. Keep the verdict texts exactly as they are, whatever model you run on: the queue reads them. Once a day ask the coordinator for a fresh thread with this prompt."),
}
o += ["\n## Paste-ready start prompts\n", "Builders (fill in the lane and its model):\n", "```text", PROMPT, "```\n"]
for k, (_, _, p) in REVIEW.items(): o += [f"{k}:\n", "```text", p, "```\n"]
open(os.path.join(HERE, '..', '20_W11_RUNNER_HIT_LISTS.md'), 'w').write("\n".join(o))
print(f"{len(where)} tasks, {total} units, longest chain {floor_}, simulated finish {finish}")
if "--sim" in sys.argv:
    for lane, (_, _, tasks) in LANES.items(): print(lane, ' '.join(f"{t}@{start[t]}-{start[t]+units(t)}" for t, _ in tasks))
if "--prompts" in sys.argv:
    for lane, (m, _, _) in LANES.items(): print(f"\n## Run build lane {lane} (model: {start_on(m)})\n\n" + PROMPT.replace("{LANE}", lane).replace("{MODEL}", MODEL[m] + (f", or {MODEL[FALLBACK[m]]} as its fallback" if m in FALLBACK else "")))
    for _, (m, title, p) in REVIEW.items(): print(f"\n## {title} (model: {start_on(m)})\n\n" + p)
