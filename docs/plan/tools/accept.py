import sys,re
# usage: accept.py D-11 "note"
d,note=sys.argv[1],sys.argv[2]
p=__import__('os').path.join(__import__('os').path.dirname(__file__),'..','03_DESIGN_DECISIONS.md')
s=open(p).read()
m=re.search(r'^### '+re.escape(d)+r' .*\n',s,re.M)
assert m,d
s=s[:m.end()]+f"- **Status: ACCEPTED 2026-12-19 by cole — {note}**\n"+s[m.end():]
open(p,'w').write(s)
