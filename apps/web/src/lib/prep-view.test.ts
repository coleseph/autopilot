import { describe, expect, it } from 'vitest';
import { gapText, isStage, statusText, tabOf } from './prep-view.js';

describe('prep view', () => {
  it('falls back to the questions tab', () => {
    expect(tabOf('gaps')).toBe('gaps');
    expect(tabOf('nope')).toBe('questions');
    expect(tabOf(undefined)).toBe('questions');
  });

  it('accepts only known stages', () => {
    expect(isStage('onsite')).toBe(true);
    expect(isStage('final')).toBe(false);
  });

  it('says why a pack is not ready', () => {
    expect(statusText({ status: 'ready', storiesOutcome: 'ok' })).toBeNull();
    expect(statusText({ status: 'partial', storiesOutcome: 'over_budget' })).toMatch(/budget/);
    expect(statusText({ status: 'needs_link', storiesOutcome: null })).toMatch(/Link/);
  });

  it('writes gaps in plain language', () => {
    const q = (id: string) => (id === 'q1' ? 'Tell me about a hard bug.' : undefined);
    const s = (id: string) => (id === 's1' ? 'Latency work' : undefined);
    expect(gapText({ kind: 'requirement_unmet', requirementId: 'r', term: 'Rust' }, q, s)).toMatch(
      /asks for Rust/,
    );
    expect(gapText({ kind: 'question_unanswered', questionId: 'q1' }, q, s)).toMatch(/hard bug/);
    expect(gapText({ kind: 'no_result', storyId: 's1' }, q, s)).toMatch(/Latency work/);
  });
});
