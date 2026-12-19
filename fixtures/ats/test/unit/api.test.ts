/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- asserts the shape of untyped JSON API responses */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../../src/server.js';

let server: FixtureServer;
beforeAll(async () => {
  server = await startFixtureServer();
});
afterAll(async () => {
  await server.close();
});

const get = async (path: string) => {
  const res = await fetch(`${server.url}${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

describe('Greenhouse Job Board API shape', () => {
  it('lists jobs with the documented keys', async () => {
    const { status, body } = await get('/greenhouse/boards-api/v1/boards/fixtureco/jobs');
    expect(status).toBe(200);
    expect(body['meta'].total).toBe(body['jobs'].length);
    expect(Object.keys(body['jobs'][0]).sort()).toEqual(
      [
        'absolute_url',
        'data_compliance',
        'id',
        'internal_job_id',
        'location',
        'metadata',
        'requisition_id',
        'title',
        'updated_at',
        'first_published',
      ].sort(),
    );
  });

  it('returns questions with typed fields for ?questions=true', async () => {
    const id = server.variants.greenhouse.find((v) => v.id === 'kitchen-sink');
    expect(id).toBeDefined();
    const list = await get('/greenhouse/boards-api/v1/boards/fixtureco/jobs');
    const job = list.body['jobs'].find((j: any) => j.title === id?.title);
    const { body } = await get(
      `/greenhouse/boards-api/v1/boards/fixtureco/jobs/${job.id}?questions=true`,
    );
    const types = new Set(body['questions'].flatMap((q: any) => q.fields.map((x: any) => x.type)));
    for (const t of [
      'input_text',
      'input_file',
      'textarea',
      'multi_value_single_select',
      'multi_value_multi_select',
    ])
      expect(types.has(t)).toBe(true);
    expect(body['questions'][0].fields[0].name).toBe('first_name');
    expect(body['compliance'][0].type).toBe('eeoc');
    expect(body['data_compliance'][0].type).toBe('gdpr');
    expect(body['demographic_questions'].questions[0].answer_options[0]).toHaveProperty('label');
    expect(body['location_questions'][0].fields[0].name).toBe('location');
  });

  it('omits questions without the flag and 404s for closed or unknown jobs', async () => {
    const list = await get('/greenhouse/boards-api/v1/boards/fixtureco/jobs');
    const one = await get(
      `/greenhouse/boards-api/v1/boards/fixtureco/jobs/${list.body['jobs'][0].id}`,
    );
    expect(one.body).not.toHaveProperty('questions');
    expect((await get('/greenhouse/boards-api/v1/boards/fixtureco/jobs/1')).status).toBe(404);
    expect((await get('/greenhouse/boards-api/v1/boards/other/jobs')).status).toBe(404);
  });
});

describe('Lever Postings API shape', () => {
  it('lists postings with documented keys', async () => {
    const { status, body } = await get('/lever/api/v0/postings/fixtureco?mode=json');
    expect(status).toBe(200);
    const p = (body as unknown as Array<Record<string, any>>)[0] ?? {};
    for (const k of [
      'id',
      'text',
      'categories',
      'hostedUrl',
      'applyUrl',
      'createdAt',
      'descriptionPlain',
      'lists',
      'workplaceType',
      'country',
    ]) {
      expect(p).toHaveProperty(k);
    }
    expect(Object.keys(p['categories'])).toEqual(
      expect.arrayContaining(['commitment', 'department', 'location', 'team']),
    );
  });
});

describe('Ashby Job Postings API shape', () => {
  it('returns apiVersion and jobs, with compensation on request', async () => {
    const { body } = await get(
      '/ashby/api/posting-api/job-board/fixtureco?includeCompensation=true',
    );
    expect(body['apiVersion']).toBe('1');
    const j = body['jobs'][0];
    for (const k of [
      'id',
      'title',
      'department',
      'team',
      'employmentType',
      'location',
      'isRemote',
      'jobUrl',
      'applyUrl',
      'descriptionHtml',
      'publishedAt',
      'secondaryLocations',
      'compensation',
    ]) {
      expect(j).toHaveProperty(k);
    }
    const plain = await get('/ashby/api/posting-api/job-board/fixtureco');
    expect(plain.body['jobs'][0]).not.toHaveProperty('compensation');
  });
});

describe('server hardening', () => {
  it('rejects foreign Host headers and unknown challenge flags', async () => {
    const res = await fetch(`${server.url}/__fixture/health`, {
      headers: { host: 'evil.example' },
    }).catch(() => undefined);
    // fetch may refuse to override Host; fall back to raw http
    if (res) expect([200, 421]).toContain(res.status);
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve) => {
      const r = request(
        `${server.url}/__fixture/health`,
        { headers: { host: 'evil.example' } },
        (m) => {
          resolve(m.statusCode ?? 0);
        },
      );
      r.end();
    });
    expect(status).toBe(421);
    const bad = await fetch(server.applyUrl('greenhouse', 'minimal') + '?challenge=bogus');
    expect(bad.status).toBe(400);
  });

  it('records API submissions and validates them', async () => {
    server.store.clear();
    const id = (await get('/greenhouse/boards-api/v1/boards/fixtureco/jobs')).body['jobs'].find(
      (j: any) => j.title === 'Minimal form',
    ).id;
    const bad = await fetch(`${server.url}/greenhouse/boards-api/v1/boards/fixtureco/jobs/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ first_name: 'A' }),
    });
    expect(bad.status).toBe(422);
    const ok = await fetch(`${server.url}/greenhouse/boards-api/v1/boards/fixtureco/jobs/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ first_name: 'A', last_name: 'B', email: 'a@b.co' }),
    });
    // resume is a required file, so JSON-only posts must still be rejected.
    expect(ok.status).toBe(422);
    expect(server.store.list().map((s) => s.outcome)).toEqual([
      'rejected_validation',
      'rejected_validation',
    ]);
  });
});
