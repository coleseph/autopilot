import json,sys,os,subprocess
HERE=os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0,HERE)
from items import I
INFLIGHT="T-001,T-002,T-005,T-007"
L=json.loads(subprocess.check_output([sys.executable,os.path.join(HERE,'lanes.py'),'3','5',INFLIGHT,'--json']))
byid={i['id']:i for i in I}; infl=set(INFLIGHT.split(','))
names={'O1':'Opus builder 1','O2':'Opus builder 2','O3':'Opus builder 3','S1':'Sonnet builder 1','S2':'Sonnet builder 2','S3':'Sonnet builder 3','S4':'Sonnet builder 4','S5':'Sonnet builder 5'}
o=[]
o.append("# 11 — Runner hit lists (BF Xcape-style parallel execution)\n")
o.append("Nine runners work through the whole roadmap in parallel: **three Opus 5.5 builders (O1–O3), five Sonnet 5.5 builders (S1–S5), and one Opus 5.5 watchdog (W)**. Each builder owns an ordered hit list computed from the dependency graph by `tools/lanes.py` (W0 first, then critical items and longest remaining path, with hot-area affinity so a runner keeps touching the same code). Design→impl items are split: the Opus design half (`T-xxx-design`, which writes `docs/design/T-xxx.md`) sits on an Opus list; the Sonnet implementation half sits on a Sonnet list and waits for it.\n")
o.append(f"In flight when this was computed (excluded from lists, but still dependencies): {INFLIGHT.replace(',',', ')}. Simulated finish: {L['span']} size-units (S=1, M=2, L=3, XL=5) against a critical path of about 34, so the lanes run close to the best the dependency graph allows.\n")
o.append("## Runner protocol (every builder)\n")
o.append("""1. Work your list **top to bottom**. For the next task, check its dependencies are merged on `main` (`git fetch origin main --depth=50` then `git log origin/main --oneline | grep 'T-xxx:'`). A `-design` dependency is met when `docs/design/T-xxx.md` exists on main.
2. If a task isn't ready, **skip ahead** to the next ready task in your list and come back later. If nothing in your list is ready, `sleep 600`, fetch, and check again. After 6 empty checks in a row, post `BLOCKED: waiting on <ids>` in your thread and keep checking every 10 minutes.
3. Build the task exactly as its block in doc 08 says; acceptance criteria and tests are the definition of done. For a `-design` task, write only `docs/design/T-xxx.md` (types, interfaces, edge cases, pending test names).
4. Branch `t-xxx-short-name` from the latest main, commit as `T-xxx: summary`, open a PR, then follow the merge rule below. Never force-push main.
5. Post one line in your thread per merged task: `DONE T-xxx (PR #n)`. Post `HEARTBEAT <task>` at least every 30 minutes while working, so the watchdog can tell slow from stalled.
6. If the code contradicts the block, or the same acceptance check fails twice, post `ESCALATE T-xxx: reason` and move on to the next ready task.
7. Before editing a hot area (doc 10 §3), check open PRs for it; if another runner holds it, take a different ready task first.
""")
o.append("## Merge rule (D-22, chosen by cole 2026-12-19: auto-merge when checks pass)\n")
o.append("""- When a PR is done, the runner runs `pnpm merge:prep --queue` and moves on. The merge queue lands it (docs/runbooks/merge-queue.md); nobody merges by hand or renumbers a migration.
- PRs for items marked "Opus review" in doc 08, and any PR touching an invariant carrier (doc 09 §3), also need the watchdog's approving review before merge. So does any change the test lock holds, with the line `Test changes: approved`. An odd-numbered PR also needs the second reviewer's (`Second Opus review: APPROVED at <sha>`).
- Until CI exists (T-003 merged), "checks pass" means the runner ran `pnpm verify` and the task's tests and pasted the result in the PR.
- cole reviews after the fact; any merge can be reverted with a `T-xxx: revert` PR.
- Pure `-design` PRs (docs only) merge without review.
""")
o.append("## Watchdog (W, Opus 5.5, every 20 minutes)\n")
o.append("""Each run: (1) list open PRs and the last 30 commits on main; (2) read each runner thread's latest lines; (3) a runner with no HEARTBEAT or DONE for 45 minutes and no PR activity is **stalled**: nudge it once; if still silent at the next run, ask the coordinator to restart that lane from its first unmerged task; (4) review every open PR that needs an Opus review (diff + item block only) and approve or request changes; (5) if a runner reports BLOCKED but its dependencies are merged, tell it to re-check; (6) post one status line: merged count, current task per runner, blocked tasks, escalations. Escalations go to cole only if they need a product decision. The watchdog writes no feature code.
""")
o.append("## Hit lists\n")
for r,lst in L['lists'].items():
    o.append(f"\n### {r} — {names[r]} ({'Opus 5.5' if r[0]=='O' else 'Sonnet 5.5'}, {len(lst)} tasks, load {L['load'][r]})\n")
    o.append("| # | Task | Title | Size | Waits on |")
    o.append("|---|---|---|---|---|")
    for n,t in enumerate(lst,1):
        tid=t['task']; iid=tid.replace('-design',''); it=byid[iid]
        deps=[d for d in it['deps']]
        if tid.endswith('-design'): title='DESIGN: '+it['title']; size='S'
        else:
            if it['model']=='OS': deps=[iid+'-design']+deps
            title=it['title']; size=it['size']
        o.append(f"| {n} | {tid} | {title} | {size} | {', '.join(deps) or '—'} |")
o.append("\n## Runner start prompt\n")
o.append("""```text
You are runner {LANE} ({MODEL}) on Autopilot, repo coleseph/autopilot. You work through your entire hit list, not one item.

Read once: CLAUDE.md (if present), docs/plan/11_RUNNER_HIT_LISTS.md (your list under "### {LANE}", the runner protocol and the merge rule), docs/plan/06_ENGINEERING_STANDARDS.md, docs/plan/05_SECURITY_MODEL.md. For each task read only its block in docs/plan/08_IMPLEMENTATION_ROADMAP.md, the ADRs and docs/design files it cites, and the code it names.

Loop: pick the first ready task in your list (dependencies merged on main), build it to its acceptance criteria with tests, open a PR 'T-xxx: summary', merge per the merge rule, post 'DONE T-xxx (PR #n)', continue. Post 'HEARTBEAT <task>' every 30 minutes. If nothing is ready, sleep 600 and re-check. Stop only when every task in your list is merged, then post 'LANE COMPLETE'.

Never submit to a real employer, never touch a CAPTCHA or bot challenge, never call a model SDK outside packages/llm-gateway, never write applications.state outside the state machine, never add a user table without RLS. If the code contradicts a block or a check fails twice, post 'ESCALATE T-xxx: reason' and move on.
```
""")
o.append('Watchdog prompt: "You are the Autopilot watchdog (Opus 5.5) for repo coleseph/autopilot. Every 20 minutes, follow the Watchdog section of docs/plan/11_RUNNER_HIT_LISTS.md. You review and coordinate; you write no feature code."\n')
open(os.path.join(HERE,'..','11_RUNNER_HIT_LISTS.md'),'w').write("\n".join(o))
for r,lst in L['lists'].items(): print(r, ' '.join(t['task'] for t in lst))
