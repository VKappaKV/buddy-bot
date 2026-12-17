import { expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { beforeEach, describe, vi } from 'vitest';
import { capture, cloudflareDiary } from '../../src/diary/capture.ts';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';

it.effect('rifiuta un messaggio senza ID prima di accedere al diario o confermare', () =>
  Effect.gen(function* () {
    const unexpected = (): never => {
      throw new Error('Il messaggio non valido non deve accedere al diario né inviare conferme');
    };
    const diary = cloudflareDiary({ prepare: unexpected, batch: unexpected });
    const error = yield* capture(
      { channel: 'telegram', id: '', userId: '2718', text: 'Nota' },
      undefined,
      { testUser: '2718' },
      unexpected,
      unexpected,
    ).pipe(Effect.provide(diary), Effect.flip);

    expect(error._tag).toBe('SchemaError');
  }),
);

describe('paired Telegram text capture', () => {
  const message = {
    channel: 'telegram',
    id: '2718:1',
    userId: '2718',
    text: 'Nota',
    sentAt: Date.parse('2026-12-01T10:00:00Z'),
    localDay: '2026-12-01',
  };
  let db: Awaited<ReturnType<typeof createD1TestDatabase>>['db'];

  beforeEach(async ({ onTestFinished }) => {
    const fixture = await createD1TestDatabase('diary-capture');
    onTestFinished(() => fixture.miniflare.dispose());
    db = fixture.db;
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0017_daily_note_retry.sql',
    ]);
    await db
      .prepare("INSERT INTO test_owners(channel,user_id) VALUES ('telegram',?)")
      .bind(message.userId)
      .run();
  });

  const deliver = (reply: (text: string) => Promise<void>, input = message, diary = cloudflareDiary(db)) =>
    Effect.runPromise(capture(input, undefined, {}, reply, async () => '').pipe(Effect.provide(diary)));

  it('uses one lookup and one atomic write batch before confirming a new note only once', async () => {
    const prepare = vi.fn(db.prepare.bind(db));
    const batches: number[] = [];
    const diary = cloudflareDiary({
      prepare,
      batch(statements) {
        batches.push(statements.length);
        return db.batch(statements);
      },
    });
    const replies: { text: string; receipt: string | null; prepared: number; batches: number[] }[] = [];
    const reply = async (text: string) => {
      const receipt = await db
        .prepare('SELECT receipt FROM diary WHERE message_id=?')
        .bind(message.id)
        .first<string>('receipt');
      replies.push({ text, receipt, prepared: prepare.mock.calls.length, batches: [...batches] });
    };

    await deliver(reply, message, diary);
    await deliver(reply, message, diary);
    expect(replies).toEqual([
      { text: 'Annotazione salvata.', receipt: 'sending', prepared: 4, batches: [3] },
    ]);
    expect(await db.prepare('SELECT receipt FROM diary').first('receipt')).toBe('sent');
    expect(await db.prepare('SELECT input_version FROM daily_note_days').first('input_version')).toBe(1);
  });

  it('rolls back the note and day together if claiming its confirmation fails', async () => {
    await db
      .prepare(`CREATE TRIGGER reject_claim BEFORE UPDATE OF receipt ON diary
        WHEN NEW.receipt='sending' BEGIN SELECT RAISE(ABORT, 'claim failed'); END`)
      .run();
    const reply = vi.fn(async () => {});
    await expect(deliver(reply)).rejects.toMatchObject({ _tag: 'StorageFailure' });
    expect(reply).not.toHaveBeenCalled();
    expect(await db.prepare('SELECT 1 FROM diary').first()).toBeNull();
    expect(await db.prepare('SELECT 1 FROM daily_note_days').first()).toBeNull();
    await db.prepare('DROP TRIGGER reject_claim').run();
    await deliver(reply);
    expect(reply).toHaveBeenCalledOnce();
  });

  it('recovers a pending receipt without replacing the stored note or dirtying its day again', async () => {
    await db
      .prepare(
        "INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day) VALUES ('telegram',?,?,?,?,?)",
      )
      .bind(message.id, message.userId, 'Originale', message.sentAt, message.localDay)
      .run();
    const reply = vi.fn(async () => {});
    await deliver(reply);
    await deliver(reply);
    expect(reply).toHaveBeenCalledExactlyOnceWith('Annotazione salvata.');
    expect(await db.prepare('SELECT text, receipt FROM diary').first()).toEqual({
      text: 'Originale',
      receipt: 'sent',
    });
    expect(await db.prepare('SELECT 1 FROM daily_note_days').first()).toBeNull();
  });

  it('ignores a sender other than the paired owner', async () => {
    const reply = vi.fn(async () => {});
    await deliver(reply, { ...message, id: '42:1', userId: '42' });
    expect(reply).not.toHaveBeenCalled();
    expect(await db.prepare('SELECT 1 FROM diary').first()).toBeNull();
    expect(await db.prepare('SELECT 1 FROM daily_note_days').first()).toBeNull();
  });
});
