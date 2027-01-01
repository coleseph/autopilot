/** T-847 part 4: the page of one interview, rendered for each stage the item can be in. */
import type { InterviewItem } from '@autopilot/contracts';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_INTERVIEWS } from '../../../../interviews/fixture.js';
import {
  InterviewsUnavailableError,
  registerInterviewSource,
  type InterviewSource,
} from '../../../../interviews/source.js';
import { registerPipelineSource } from '../../../../pipeline/source.js';
import { PipelineUnavailableError } from '../../../../pipeline/source-types.js';
import InterviewPage from './page.js';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('../actions.js', () => ({ interviewAction: vi.fn() }));
vi.mock('../parts.js', () => ({
  Action: (p: { action: string }) => <button>{`action:${p.action}`}</button>,
}));
vi.mock('./prep-body.js', () => ({ PrepBody: (p: { tab: string }) => <i>{`prep:${p.tab}`}</i> }));
vi.mock('@autopilot/ui', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return { ...real, ActionForm: (p: { children: unknown }) => <form>{p.children as never}</form> };
});

const ID = (n: number): string => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = FIXTURE_INTERVIEWS[0] as InterviewItem;

function source(items: readonly InterviewItem[]): InterviewSource {
  return { list: () => Promise.resolve(items), prepPack: () => Promise.resolve(null) };
}

async function html(id: string, tab?: string): Promise<string> {
  const el = await InterviewPage({
    params: Promise.resolve({ itemId: id }),
    searchParams: Promise.resolve(tab === undefined ? {} : { tab }),
  });
  const { prelude } = await prerender(el);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

// Each test starts on fixtures and no applications: the real sources read cookies, and a test may
// leave its own.
beforeEach(() => {
  registerInterviewSource(source(FIXTURE_INTERVIEWS));
  registerPipelineSource({ list: () => Promise.resolve([]) } as never);
});

afterEach(() => {
  registerInterviewSource(source(FIXTURE_INTERVIEWS));
});

describe('interview page (T-847 AC 1, AC 4)', () => {
  it('an unlinked item asks which application it is', async () => {
    registerInterviewSource(source(FIXTURE_INTERVIEWS));
    registerPipelineSource({
      list: () => Promise.resolve([{ id: 'a1', company: 'Acme', title: 'Engineer' }] as never),
    } as never);
    const out = await html(ID(6));
    expect(out).toContain('Which application is this?');
    expect(out).toContain('Acme: Engineer');
    expect(out).not.toContain('prep:');
  });

  it('says so when there are no applications, or they cannot be loaded', async () => {
    registerInterviewSource(source(FIXTURE_INTERVIEWS));
    registerPipelineSource({ list: () => Promise.resolve([]) } as never);
    expect(await html(ID(6))).toContain('You have no applications yet');
    registerPipelineSource({
      list: () => Promise.reject(new PipelineUnavailableError()),
    } as never);
    expect(await html(ID(6))).toContain('We could not load your applications');
    registerPipelineSource({ list: () => Promise.reject(new Error('boom')) } as never);
    await expect(html(ID(6))).rejects.toThrow('boom');
  });

  it('a linked item shows its next step, the application link, the prep tab and the controls', async () => {
    const out = await html(ID(1), 'stories');
    expect(out).toContain('Next step:');
    expect(out).toContain('/applications/50000000-0000-4000-8000-000000000001');
    expect(out).toContain('prep:stories');
    expect(out).toContain('Practice interview questions');
    expect(out).toContain('action:dismiss');
    expect(out).toContain('Interview time (UTC)');
    expect(out).toContain('Pick a time with calendly');
  });

  it('a past interview offers the thank-you note', async () => {
    expect(await html(ID(5))).toContain('action:thank_you');
  });
});

describe('interview page details (T-847 AC 4)', () => {
  it('shows the invitation details and hides the place when it is a link', async () => {
    const item: InterviewItem = {
      ...base,
      id: ID(20),
      status: 'scheduled',
      scheduledAt: '2099-12-30T15:00:00.000Z',
      timeZone: 'America/New_York',
      invitation: {
        format: 'video',
        location: 'Room 4',
        meetingUrl: 'https://meet.example.com/x',
        interviewers: ['Ada', 'Grace'],
      },
    } as InterviewItem;
    registerInterviewSource(source([item]));
    const out = await html(ID(20));
    expect(out).toContain('Room 4');
    expect(out).toContain('Join the call');
    expect(out).toContain('Ada, Grace');
    expect(out).toContain('When (your time zone)');
    registerInterviewSource(
      source([
        { ...item, invitation: { ...item.invitation, location: 'https://x.example' } } as never,
      ]),
    );
    expect(await html(ID(20))).not.toContain('Place');
  });

  it('a cancelled item says so and offers no scheduling link or reminder', async () => {
    registerInterviewSource(
      source([{ ...base, id: ID(21), cancelledAt: '2026-12-20T10:00:00.000Z' }]),
    );
    const out = await html(ID(21));
    expect(out).toContain('Cancelled');
    expect(out).not.toContain('Pick a time with');
  });

  it('refuses a bad id and an unknown item, and shows an error state when the source is down', async () => {
    await expect(html('not-an-id')).rejects.toThrow('NOT_FOUND');
    await expect(html(ID(99))).rejects.toThrow('NOT_FOUND');
    registerInterviewSource({
      list: () => Promise.reject(new InterviewsUnavailableError()),
      prepPack: () => Promise.resolve(null),
    });
    expect(await html(ID(1))).toContain('not available right now');
    registerInterviewSource({
      list: () => Promise.reject(new Error('boom')),
      prepPack: () => Promise.resolve(null),
    });
    await expect(html(ID(1))).rejects.toThrow('boom');
  });
});
