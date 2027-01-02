/** T-809: a `gh` for the queue's tests, written to a file and put first on the PATH. */

/** Answers the queue's REST calls from a bare repository and a state file. */
export const GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const [remote, stateFile] = [process.env.FAKE_REMOTE, process.env.FAKE_STATE];
const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const git = (...a) => execFileSync('git', a, { cwd: remote, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const args = process.argv.slice(3);
const url = args[0].replace('repos/coleseph/autopilot/', '');
const field = (k) => (args.find((a) => a.startsWith(k + '=')) || '').slice(k.length + 1);
const verb = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
const [path, query = ''] = url.split('?');
const q = new URLSearchParams(query);
const out = (v) => { fs.writeFileSync(stateFile, JSON.stringify(s)); if (v !== undefined) console.log(JSON.stringify(v)); process.exit(0); };
const fail = (m) => { console.error(m); process.exit(1); };
const merged = (onto, sha, parents, msg) => {
  let tree;
  try { tree = git('merge-tree', '--write-tree', onto, sha); } catch { fail('409 conflict'); }
  return git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', msg);
};
let m;
if (path === 'pulls') out(s.pulls.filter((p) => p.open).map((p) => ({ number: p.number, title: 'T-1: x', body: '', draft: false, base: { ref: 'main' }, head: { sha: git('rev-parse', 'pr' + p.number), ref: 'pr' + p.number, repo: { full_name: 'coleseph/autopilot' } }, labels: p.labels === false ? [] : ['merge-queue', ...(p.first ? ['goes-first'] : [])].map((name) => ({ name })) })));
if ((m = /^issues\/(\d+)\/events$/.exec(path))) out(s.pulls.find((x) => x.number === Number(m[1])).unlabelled ? [{ event: 'labeled', label: { name: 'merge-queue' } }] : [{ event: 'renamed' }]);
if ((m = /^issues\/(\d+)\/labels$/.exec(path))) { s.pulls.find((x) => x.number === Number(m[1])).labels = field('labels[]'); out([]); }
if ((m = /^issues\/(\d+)\/comments$/.exec(path))) {
  const p = s.pulls.find((x) => x.number === Number(m[1]));
  if (verb === 'POST') p.comments.push(field('body'));
  out(verb === 'POST' ? { id: 1 } : p.comments.map((body) => ({ body, created_at: '2026-01-01T00:00:00Z', author_association: body.startsWith('Watchdog') ? 'OWNER' : 'NONE' })));
}
if (/^pulls\/\d+\/reviews$/.test(path)) out([]);
if (/^commits\/\w+\/check-runs$/.test(path)) out({ check_runs: ['github-actions', 'github-advanced-security'].map((slug, id) => ({ id, name: q.get('check_name'), status: s.passed && !s.passed.includes(path.split('/')[1]) ? 'in_progress' : 'completed', conclusion: q.get('check_name') === 'coverage' && (s.short || []).includes(path.split('/')[1]) ? 'skipped' : 'success', app: { slug }, details_url: null })) });
if ((m = /^actions\/workflows\/(.+)\/runs$/.exec(path))) {
  if (q.get('branch') === 'main') out({ workflow_runs: [{ id: 1, status: 'completed', conclusion: 'success', head_sha: 'x' }] });
  const runs = s.runs.filter((r) => r.workflow === m[1] && r.sha === q.get('head_sha'));
  // Slow tests count as passed unless a test asks to see them run.
  if (m[1] === 'slow.yml' && !s.slowTests) runs.push({ id: 1, status: 'completed', conclusion: 'success' });
  out({ workflow_runs: runs });
}
if ((m = /^actions\/workflows\/(.+)\/dispatches$/.exec(path))) {
  s.runs.push({ id: s.runs.length + 1, workflow: m[1], pull: field('inputs[pull]'), main: field('inputs[main]'), cars: field('inputs[cars]'), display_title: 'merge-train ' + field('inputs[list]'), sha: git('rev-parse', field('ref')), status: 'queued', conclusion: null });
  out();
}
if ((m = /^actions\/runs\/(\d+)\/jobs$/.exec(path))) out({ jobs: s.runs[Number(m[1]) - 1].jobs || [] });
if ((m = /^check-runs\/(\d+)\/annotations$/.exec(path))) out((s.annotations || {})[m[1]] || []);
if ((m = /^actions\/runs\/(\d+)\/cancel$/.exec(path))) { Object.assign(s.runs[Number(m[1]) - 1], { status: 'completed', conclusion: 'cancelled' }); out({}); }
if ((m = /^actions\/runs\/(\d+)\/rerun-failed-jobs$/.exec(path))) { Object.assign(s.runs[Number(m[1]) - 1], { status: 'queued', conclusion: null, run_attempt: 2 }); out({}); }
if (path === 'git/refs') { git('update-ref', field('ref'), field('sha')); out({}); }
if (path.startsWith('git/refs/heads/')) { git('update-ref', '-d', path.slice(4)); out(); }
if (path === 'merges') {
  const onto = git('rev-parse', field('base'));
  const sha = merged(onto, field('head'), [onto, field('head')], field('commit_message'));
  git('update-ref', 'refs/heads/' + field('base'), sha);
  out({ sha });
}
if ((m = /^pulls\/(\d+)\/merge$/.exec(path))) {
  const main = git('rev-parse', 'main');
  // Only the App's token may change workflow files.
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GH_TOKEN !== 'app' && git('diff', '--name-only', main + '...' + field('sha')).includes('.github/workflows/')) fail('403');
  if (s.pulls.find((p) => p.number === Number(m[1])).open === false) fail('405 already merged');
  git('update-ref', 'refs/heads/main', merged(main, field('sha'), [main], 'landed #' + m[1]));
  s.pulls.find((p) => p.number === Number(m[1])).open = false;
  if (s.loseAnswers) { fs.writeFileSync(stateFile, JSON.stringify(s)); fail('502'); }
  out({ merged: true });
}
if ((m = /^pulls\/(\d+)$/.exec(path))) out({ merged: !s.pulls.find((p) => p.number === Number(m[1])).open });
fail('unexpected call: ' + verb + ' ' + url);
`;
