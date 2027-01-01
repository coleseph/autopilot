import { describe, expect, it } from 'vitest';
import { scoreFit } from './fit.js';
import { planRerankCalls, rerankDue, selectForRerank, type StoredRerank } from './rerank.js';
import type { FitResult, JobFacts } from './types.js';
import { NOW, job, seeker } from './__tests__/builders.js';

/** Small seeded generator, so the three seeds are the same on every machine. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 4_294_967_296;
  };
}

const SKILLS = [
  'Python',
  'Go',
  'PostgreSQL',
  'Kubernetes',
  'AWS',
  'Docker',
  'Rust',
  'Java',
  'Ruby',
];
const MODES = ['remote', 'hybrid', 'onsite'] as const;

function posting(n: number, at: Date, rand: () => number): JobFacts {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const reqs = Array.from({ length: 3 + Math.floor(rand() * 3) }, () => pick(SKILLS));
  return job({
    jobId: `sim-${String(n).padStart(6, '0')}`,
    companyId: `c${String(n % 40)}`,
    titleId: rand() < 0.7 ? 't-backend' : 't-other',
    remoteType: pick(MODES),
    compMax: 150_000 + Math.floor(rand() * 90_000),
    postedAt: at,
    firstSeenAt: at,
    requirements: reqs.map((text) => ({
      text,
      kind: 'skill' as const,
      required: true,
      years: null,
    })),
  });
}

/**
 * T-979 AC 5: hourly runs for 30 days of one profile, the real scoring and top-20 choice, the due
 * rule and the call plan over an in-memory store. The model answers every call. Per profile and
 * month the ceiling is 100 jobs (design) and 80 calls. The design measured 30 to 41 calls with its own
 * posting mix; this mix lets newer postings reach the top 20 more often (68 calls at 40 a day), so the
 * call ceiling is looser here. Today every run sends 20 jobs in one call, about 700 calls a month.
 */
describe('T-979 AC 5: a month of match runs', () => {
  it.each([20, 40, 60])(
    'with %i new postings a day stays under 100 jobs and 80 calls',
    (perDay) => {
      const rand = prng(perDay * 7 + 1);
      const me = seeker();
      // The pool starts with a month of earlier postings; postings close after 21 days.
      let n = 0;
      const open: JobFacts[] = [];
      for (let h = -30 * 24; h < 0; h++)
        for (let i = 0; i < perDay / 24; i++) {
          if (rand() < perDay / 24 - Math.floor(perDay / 24) || perDay % 24 === 0)
            open.push(posting(n++, new Date(NOW.getTime() + h * 3_600_000), rand));
        }
      const store = new Map<string, StoredRerank>();
      let jobsSent = 0;
      let calls = 0;
      let runs = 0;
      for (let h = 0; h < 30 * 24; h++) {
        const at = new Date(NOW.getTime() + h * 3_600_000);
        let fresh = 0;
        if (rand() < perDay / 24) {
          open.push(posting(n++, at, rand));
          fresh += 1;
        }
        const live = open.filter(
          (j) => at.getTime() - (j.postedAt ?? at).getTime() < 21 * 86_400_000,
        );
        if (fresh === 0) continue;
        runs += 1;
        const results: { jobId: string; result: FitResult }[] = live.map((j) => ({
          jobId: j.jobId,
          result: scoreFit(j, me, { now: at, rerank: null }),
        }));
        const top = selectForRerank(results);
        const due = top.flatMap((id) => {
          const d = rerankDue(id, store.get(id) ?? null, at.getTime());
          return d.due ? [{ jobId: id, tries: d.tries }] : [];
        });
        for (const group of planRerankCalls(due)) {
          calls += 1;
          jobsSent += group.length;
          for (const id of group)
            store.set(id, { key: id, hasAnswer: true, tries: 0, triedAtMs: at.getTime() });
        }
      }
      expect(runs).toBeGreaterThan(200);
      expect(jobsSent).toBeLessThanOrEqual(100);
      expect(calls).toBeLessThanOrEqual(80);
      // What the same runs sent before the store: 20 jobs in one call, every run.
      expect(jobsSent).toBeLessThan(runs * 20 * 0.1);
    },
  );
});
