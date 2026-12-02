import { createDailyNoteStore } from './daily-note-store.ts';

export type DiaryCorrection = {
  ownerId: string;
  sourceMessageId: string;
  commandId: string;
  text: string;
  at: number;
};

const validDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [year, month, date] = day.split('-').map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && date >= 1 && date <= daysInMonth[month - 1];
};

/** Corrects one owner's Telegram note, preserving its original day and durable text history. */
export async function correctDiaryEntry(
  db: D1Database,
  { ownerId, sourceMessageId, commandId, text, at }: DiaryCorrection,
): Promise<'corrected' | 'replay' | 'unchanged' | 'missing'> {
  if (!ownerId || !sourceMessageId || !commandId || !text.trim() || !Number.isSafeInteger(at))
    return 'unchanged';

  const prior = await db
    .prepare(
      'SELECT source_message_id, new_text FROM diary_corrections WHERE owner_id=? AND command_id=? LIMIT 1',
    )
    .bind(ownerId, commandId)
    .first<{ source_message_id: string; new_text: string }>();
  if (prior)
    return prior.source_message_id === sourceMessageId && prior.new_text === text ? 'replay' : 'unchanged';

  const source = await db
    .prepare(
      "SELECT text, local_day FROM diary WHERE channel='telegram' AND message_id=? AND owner=? LIMIT 1",
    )
    .bind(sourceMessageId, ownerId)
    .first<{ text: string; local_day: string | null }>();
  if (!source || !source.local_day || !validDay(source.local_day)) return 'missing';
  const insertReceipt = db
    .prepare(
      "INSERT INTO diary_corrections (owner_id, command_id, source_message_id, local_day, old_text, new_text, corrected_at) SELECT ?, ?, message_id, local_day, text, ?, ? FROM diary WHERE channel='telegram' AND message_id=? AND owner=? AND local_day=? AND EXISTS (SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?) ON CONFLICT(owner_id, command_id) DO NOTHING",
    )
    .bind(ownerId, commandId, text, at, sourceMessageId, ownerId, source.local_day, sourceMessageId, ownerId);
  const updateSource = db
    .prepare(
      "UPDATE diary SET text=? WHERE channel='telegram' AND message_id=? AND owner=? AND local_day=? AND text<>? AND text=(SELECT old_text FROM diary_corrections WHERE owner_id=? AND command_id=? AND source_message_id=? AND new_text=?) AND changes()>0",
    )
    .bind(text, sourceMessageId, ownerId, source.local_day, text, ownerId, commandId, sourceMessageId, text);
  const dirty = createDailyNoteStore(db).dirtyStatement(ownerId, source.local_day);
  if (!dirty) return 'missing';

  const results = await db.batch([insertReceipt, updateSource, dirty]);
  if (results[1]?.meta?.changes) return 'corrected';
  if (results[0]?.meta?.changes) return 'unchanged';
  const racedReplay = await db
    .prepare(
      'SELECT 1 FROM diary_corrections WHERE owner_id=? AND command_id=? AND source_message_id=? AND new_text=? LIMIT 1',
    )
    .bind(ownerId, commandId, sourceMessageId, text)
    .first();
  return racedReplay ? 'replay' : 'unchanged';
}
