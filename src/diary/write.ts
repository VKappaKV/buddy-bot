import { createDailyNoteStore } from '../daily/note/store.ts';

export type DiarySourceWrite = {
  statement: D1PreparedStatement;
  day?: { ownerId: string; localDay: string };
};

/** Keeps changes()-dependent invalidation adjacent to its source write in one transaction. */
export function writeDiaryBatch(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  input: {
    before?: D1PreparedStatement[];
    sourceWrite?: DiarySourceWrite;
    after?: D1PreparedStatement[];
  },
) {
  const statements = [...(input.before ?? [])];
  if (input.sourceWrite) {
    const { statement, day } = input.sourceWrite;
    const dirty = day ? createDailyNoteStore(db).dirtyStatement(day.ownerId, day.localDay) : null;
    if (day && !dirty) throw new Error('Invalid diary source day');
    statements.push(statement);
    if (dirty) statements.push(dirty);
  }
  return db.batch([...statements, ...(input.after ?? [])]);
}
