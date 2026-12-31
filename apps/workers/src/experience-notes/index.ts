import type { WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import type { NotePurgeInput, NoteReadInput } from './workflow.js';

export {
  NotePurgeInput,
  NoteReadInput,
  registerExperienceNotePurge,
  registerExperienceNoteRead,
  type NoteReadDeps,
  type NoteReadOutcome,
} from './workflow.js';

/** Outbox handler for `workflow.experience_note_read`: the outbox idempotency key is the workflow id. */
export const experienceNoteReadHandler = (workflow: WorkflowDefinition<NoteReadInput>) =>
  startsWorkflow('workflow.experience_note_read', workflow, (p) => ({
    noteId: p.noteId,
    userId: p.userId,
    round: p.round,
  }));

/** Outbox handler for `workflow.experience_note_purge`: one sleeping workflow for each note. */
export const experienceNotePurgeHandler = (workflow: WorkflowDefinition<NotePurgeInput>) =>
  startsWorkflow('workflow.experience_note_purge', workflow, (p) => ({
    noteId: p.noteId,
    userId: p.userId,
    purgeAfterMs: p.purgeAfterMs,
  }));
