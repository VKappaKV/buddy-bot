import { beforeEach, describe, expect, it } from 'vitest';
import { correctDiaryEntry } from '../../src/diary/correction.ts';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';

describe('atomic diary correction with real D1', () => {
  let db: Awaited<ReturnType<typeof createD1TestDatabase>>['db'];
  const correction = {
    ownerId: 'owner',
    sourceMessageId: 'source',
    commandId: 'correction',
    text: 'Corrected',
    at: Date.parse('2026-12-02T10:00:00Z'),
  };

  beforeEach(async ({ onTestFinished }) => {
    const fixture = await createD1TestDatabase('diary-correction');
    onTestFinished(() => fixture.miniflare.dispose());
    db = fixture.db;
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0008_diary_corrections.sql',
      '0017_daily_note_retry.sql',
    ]);
    await db
      .prepare(
        "INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day) VALUES ('telegram','source','owner','Original',1,'2026-12-01')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO daily_note_days (owner_id,local_day,input_version,final_version) VALUES ('owner','2026-12-01',1,0)",
      )
      .run();
  });

  it('rolls back history and source when day invalidation fails, then permits retry', async () => {
    await db
      .prepare(
        "CREATE TRIGGER reject_dirty BEFORE UPDATE OF input_version ON daily_note_days BEGIN SELECT RAISE(ABORT, 'dirty failed'); END",
      )
      .run();
    await expect(correctDiaryEntry(db, correction)).rejects.toThrow();
    expect(await db.prepare('SELECT text FROM diary').first('text')).toBe('Original');
    expect(await db.prepare('SELECT 1 FROM diary_corrections').first()).toBeNull();
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(1);
    await db.prepare('DROP TRIGGER reject_dirty').run();
    expect(await correctDiaryEntry(db, correction)).toBe('corrected');
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(2);
  });

  it('concurrent command replays change the source and invalidate its day exactly once', async () => {
    expect(
      (await Promise.all([correctDiaryEntry(db, correction), correctDiaryEntry(db, correction)])).sort(),
    ).toEqual(['corrected', 'replay']);
    expect(await db.prepare('SELECT text FROM diary').first('text')).toBe('Corrected');
    expect(await db.prepare('SELECT COUNT(*) AS count FROM diary_corrections').first('count')).toBe(1);
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(2);
  });

  it('a no-op history insert never dirties the day and cannot overwrite a later correction', async () => {
    const noOp = { ...correction, text: 'Original' };
    expect(await correctDiaryEntry(db, noOp)).toBe('unchanged');
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(1);
    expect(await correctDiaryEntry(db, { ...correction, commandId: 'later' })).toBe('corrected');
    expect(await correctDiaryEntry(db, noOp)).toBe('replay');
    expect(await correctDiaryEntry(db, { ...correction, commandId: 'other-owner', ownerId: 'other' })).toBe(
      'missing',
    );
    expect(await db.prepare('SELECT text FROM diary').first('text')).toBe('Corrected');
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(2);
  });
});
