/**
 * Labelled ranking set for fit scoring (T-309 AC 3). Each case is one posting for the reference
 * seeker in builders.ts (senior backend engineer, Seattle, remote or hybrid, $150k floor / $190k
 * target, Python/Go/PostgreSQL/Kubernetes/AWS/Docker/gRPC, 7 years, US person, no clearance).
 *
 * `label` is a 1–5 "would I want this in my queue" judgement written from the description alone,
 * before looking at any score: 5 = apply today, 1 = never. Cases that a hard filter removes are
 * not here (they never reach ranking). Replace with real users' labels once T-507 collects them.
 */
import type { JobFacts } from '../types.js';
import { BELLEVUE, SEATTLE, daysAgo, job, req } from './builders.js';

export interface LabelledCase {
  readonly name: string;
  readonly label: 1 | 2 | 3 | 4 | 5;
  readonly job: JobFacts;
}

const dataEng = [req('Spark'), req('Scala'), req('Airflow'), req('Python', false)];
const frontend = [req('React'), req('TypeScript'), req('CSS'), req('GraphQL', false)];
const mobile = [req('Swift'), req('Kotlin'), req('iOS'), req('Android')];
const javaShop = [req('Java'), req('Spring Boot'), req('Oracle'), req('Kubernetes', false)];
const sre = [
  req('Kubernetes'),
  req('Terraform'),
  req('AWS'),
  req('Go', false),
  req('Prometheus', false),
];
const ml = [req('PyTorch'), req('Python'), req('CUDA'), req('PhD', false)];

const pay = (min: number, max: number) => ({ compMin: min, compMax: max });
const noPay = { compMin: null, compMax: null };

export const LABELLED: readonly LabelledCase[] = [
  { name: 'ideal remote backend, fresh, top pay', label: 5, job: job() },
  {
    name: 'ideal backend, hybrid Seattle',
    label: 5,
    job: job({ remoteType: 'hybrid', locations: [SEATTLE] }),
  },
  {
    name: 'ideal backend, hybrid Bellevue, no pay listed',
    label: 5,
    job: job({ remoteType: 'hybrid', locations: [BELLEVUE], ...noPay }),
  },
  { name: 'backend, staff level, remote', label: 4, job: job({ seniority: 'staff' }) },
  {
    name: 'backend, mid level, remote, pay at floor',
    label: 3,
    job: job({ seniority: 'mid', ...pay(150_000, 160_000) }),
  },
  {
    name: 'backend, three weeks old',
    label: 4,
    job: job({ postedAt: daysAgo(21), firstSeenAt: daysAgo(21) }),
  },
  {
    name: 'backend, two months old, likely ghost',
    label: 2,
    job: job({ postedAt: daysAgo(60), ghostScore: 0.8 }),
  },
  { name: 'backend, pay just under target', label: 4, job: job(pay(160_000, 180_000)) },
  { name: 'backend, pay at floor only', label: 3, job: job(pay(150_000, 152_000)) },
  { name: 'SRE overlapping skills, remote', label: 4, job: job({ requirements: sre }) },
  {
    name: 'SRE, staff, no pay',
    label: 3,
    job: job({ requirements: sre, seniority: 'staff', ...noPay }),
  },
  { name: 'Java shop, senior, remote', label: 2, job: job({ requirements: javaShop }) },
  {
    name: 'Java shop, junior, low pay',
    label: 1,
    job: job({ requirements: javaShop, seniority: 'junior', ...pay(150_000, 155_000) }),
  },
  { name: 'data engineering, senior, remote', label: 2, job: job({ requirements: dataEng }) },
  {
    name: 'data engineering, principal, old',
    label: 1,
    job: job({ requirements: dataEng, seniority: 'principal', postedAt: daysAgo(45) }),
  },
  { name: 'frontend, senior, remote', label: 1, job: job({ requirements: frontend }) },
  { name: 'mobile, senior, remote', label: 1, job: job({ requirements: mobile }) },
  { name: 'ML research, senior, remote', label: 2, job: job({ requirements: ml }) },
  { name: 'backend, engineering manager track', label: 3, job: job({ seniority: 'manager' }) },
  { name: 'backend, director', label: 1, job: job({ seniority: 'director' }) },
  {
    name: 'backend, intern',
    label: 1,
    job: job({ seniority: 'intern', ...pay(150_000, 150_000) }),
  },
  { name: 'backend, no requirements parsed, fresh', label: 4, job: job({ requirements: [] }) },
  { name: 'backend, level unknown', label: 4, job: job({ seniority: null }) },
  {
    name: 'backend, 10+ years asked',
    label: 3,
    job: job({
      requirements: [
        req('10+ years of experience', true, 'experience', 10),
        req('Go'),
        req('PostgreSQL'),
      ],
    }),
  },
  {
    name: 'Kotlin backend services, senior, remote',
    label: 2,
    job: job({
      requirements: [req('Kotlin'), req('JVM'), req('PostgreSQL'), req('Kubernetes', false)],
    }),
  },
  {
    name: 'Go + gRPC microservices, remote',
    label: 5,
    job: job({ requirements: [req('Go'), req('gRPC'), req('Docker'), req('AWS', false)] }),
  },
  {
    name: 'Python + AWS serverless, remote, slightly low pay',
    label: 4,
    job: job({
      requirements: [req('Python'), req('AWS'), req('Lambda'), req('DynamoDB', false)],
      ...pay(165_000, 185_000),
    }),
  },
  {
    name: 'Ruby on Rails, senior, remote',
    label: 2,
    job: job({ requirements: [req('Ruby'), req('Rails'), req('PostgreSQL'), req('Redis', false)] }),
  },
  {
    name: 'C++ low latency trading, senior',
    label: 1,
    job: job({ requirements: [req('C++'), req('Linux'), req('low latency'), req('FPGA', false)] }),
  },
  {
    name: 'backend, month old, pay under target, staff',
    label: 3,
    job: job({ postedAt: daysAgo(30), seniority: 'staff', ...pay(165_000, 175_000) }),
  },
];
