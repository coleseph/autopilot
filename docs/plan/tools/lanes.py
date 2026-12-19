"""Partition roadmap items into per-runner hit lists (BF Xcape style).
Each OS item splits into an Opus design task (D) and a Sonnet impl task (I).
Greedy list scheduling by longest remaining path, with hot-area affinity."""
import sys, os, collections, json
sys.path.insert(0, os.path.dirname(__file__))
from items import I
W = {"S": 1, "M": 2, "L": 3, "XL": 5}
DONE = set(sys.argv[3].split(",")) if len(sys.argv) > 3 and sys.argv[3] else set()
NO, NS = int(sys.argv[1]), int(sys.argv[2])
byid = {i['id']: i for i in I}
tasks = {}
for i in I:
    if i['id'] in DONE: continue
    if i['model'] == 'OS':
        tasks[i['id']+'-design'] = dict(item=i['id'], kind='design', model='O', w=1, deps=[d for d in i['deps'] if d not in DONE])
        tasks[i['id']] = dict(item=i['id'], kind='impl', model='S', w=W[i['size']], deps=[i['id']+'-design'])
    else:
        tasks[i['id']] = dict(item=i['id'], kind='build', model=i['model'], w=W[i['size']], deps=[d for d in i['deps'] if d not in DONE])
# design tasks also need deps; impl needs design + item deps
for t, v in list(tasks.items()):
    if v['kind'] == 'impl':
        v['deps'] = [v['item']+'-design'] + [d for d in byid[v['item']]['deps'] if d not in DONE]
dependents = collections.defaultdict(list)
for t, v in tasks.items():
    for d in v['deps']: dependents[d].append(t)
memo = {}
def tail(t):
    if t in memo: return memo[t]
    memo[t] = tasks[t]['w'] + max([tail(x) for x in dependents[t]], default=0); return memo[t]
runners = [f"O{k+1}" for k in range(NO)] + [f"S{k+1}" for k in range(NS)]
free = {r: 0 for r in runners}; lists = {r: [] for r in runners}; hot = {r: set() for r in runners}
fin = {}
remaining = set(tasks)
while remaining:
    ready = [t for t in remaining if all(d in fin for d in tasks[t]['deps'])]
    # pick the ready task with longest tail
    ready.sort(key=lambda t: (0 if byid[tasks[t]['item']]['wave']==0 else 1, -(tail(t) + (4 if byid[tasks[t]['item']]['pri']=='CRITICAL' else 0)), t))
    t = ready[0]; v = tasks[t]
    start_min = max([fin[d] for d in v['deps']], default=0)
    cands = [r for r in runners if r[0] == v['model']]
    area = byid[v['item']]['hot'].split('/')[0:2]; area = '/'.join(area)
    def cost(r): return (max(free[r], start_min), 0 if area in hot[r] else 1)
    r = min(cands, key=cost)
    s = max(free[r], start_min); fin[t] = s + v['w']; free[r] = fin[t]
    lists[r].append((t, s, fin[t])); hot[r].add(area); remaining.discard(t)
span = max(fin.values())
out = dict(span=span, lists={r: [dict(task=t, start=s, end=e) for t, s, e in L] for r, L in lists.items()},
           load={r: sum(e - s for _, s, e in L) for r, L in lists.items()})
print(json.dumps(out) if '--json' in sys.argv else f"O={NO} S={NS} makespan={span} load={out['load']}")
