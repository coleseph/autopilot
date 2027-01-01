/** T-1021: the web application page offers "I sent it myself" and its Undo; the action words refusals. */
import { SELF_SENT_TEXT } from '@autopilot/app-client/applications';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixturePipelineSource, FIXTURE_PIPELINE } from '../../../pipeline/fixture.js';
import { registerPipelineSource, type PipelineSource } from '../../../pipeline/source.js';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../../lib/session.js', () => ({ requireSession: () => Promise.resolve(undefined) }));

const { default: ApplicationPage } = await import('./[applicationId]/page.js');
const { markSentAction, undoMarkSentAction } = await import('./[applicationId]/actions.js');

const idIn = (state: string): string => {
  const app = FIXTURE_PIPELINE.find((a) => a.state === state);
  if (app === undefined) throw new Error(`no fixture in ${state}`);
  return app.id;
};
const detail = async (applicationId: string): Promise<string> =>
  renderToStaticMarkup(await ApplicationPage({ params: Promise.resolve({ applicationId }) }));
const form = (id: string): FormData => {
  const f = new FormData();
  f.set('applicationId', id);
  return f;
};
const idle = { ok: true, message: '' } as const;

let source: PipelineSource;
beforeAll(() => {
  source = createFixturePipelineSource();
  registerPipelineSource(source);
});

describe('I sent it myself on the web page (T-1021)', () => {
  it('T-1021 AC 1: is offered in the five states and not while a send is under way', async () => {
    for (const state of ['awaiting_review', 'approved', 'manual_prep', 'auto_ready', 'needs_you']) {
      expect(await detail(idIn(state)), state).toContain(SELF_SENT_TEXT.mark);
    }
    expect(await detail(idIn('submitting'))).not.toContain(SELF_SENT_TEXT.mark);
    expect(await detail(idIn('queued'))).not.toContain(SELF_SENT_TEXT.mark);
  });

  it('T-1021 AC 4: the action says what happened, and words a refusal itself', async () => {
    const id = idIn('awaiting_review');
    expect(await markSentAction(idle, form(id))).toEqual({
      ok: true,
      message: SELF_SENT_TEXT.marked,
    });
    expect(await undoMarkSentAction(idle, form(id))).toEqual({
      ok: true,
      message: SELF_SENT_TEXT.undone,
    });
    registerPipelineSource({
      ...source,
      markSent: () => Promise.resolve({ ok: false, kind: 'workflow_waiting' }),
    });
    expect(await markSentAction(idle, form(id))).toEqual({
      ok: false,
      summary: [SELF_SENT_TEXT.waiting],
    });
    expect(await markSentAction(idle, form('not-an-id'))).toEqual({
      ok: false,
      summary: [SELF_SENT_TEXT.state],
    });
    registerPipelineSource(source);
  });

  it('T-1021 AC 8: both new actions and both routes have a parity row', () => {
    const parity = readFileSync(
      new URL('../../../../../../docs/plan/mobile/tools/parity.py', import.meta.url),
      'utf8',
    );
    for (const name of [
      'markSentAction',
      'undoMarkSentAction',
      'applications.markSent',
      'applications.undo_submit',
    ])
      expect(parity).toContain(name);
  });

  it('T-1021 AC 5: the page words the mark as yours, never as confirmed by the site', async () => {
    expect(SELF_SENT_TEXT.marked).toContain('by you');
    expect(SELF_SENT_TEXT.marked).not.toMatch(/confirm/iu);
  });
});
