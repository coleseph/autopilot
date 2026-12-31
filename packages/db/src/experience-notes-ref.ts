/** The encryption bindings of a note's two encrypted columns; the API and the worker must use the same ones. */
export const noteTextRef = (userId: string, noteId: string) => ({
  userId,
  table: 'experience_notes',
  column: 'enc_text',
  rowId: noteId,
});
export const noteReadingRef = (userId: string, noteId: string) => ({
  userId,
  table: 'experience_notes',
  column: 'enc_reading',
  rowId: noteId,
});
