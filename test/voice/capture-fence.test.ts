import { Effect } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { capture, cloudflareDiary, type RouteDiaryText } from '../../src/diary/capture.ts';

describe('deferred voice capture fence', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  const ownerId = 'voice-owner';
  const messageId = `${ownerId}:voice-1`;
  const token = 'lease-current';
  let lastReplies: string[] = [];

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('voice-capture-fence');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0016_voice_deferred.sql',
      '0017_daily_note_retry.sql',
    ]);
    await db.prepare("INSERT INTO test_owners(channel,user_id) VALUES ('telegram',?)").bind(ownerId).run();
    const now = Date.now();
    await db
      .prepare(`INSERT INTO voice_deferred_jobs
      (owner_id,message_id,job_json,status,next_attempt_at,expires_at,lease_token,lease_until,created_at)
      VALUES (?,?, '{}','pending',?,?,?,?,?)`)
      .bind(ownerId, messageId, now, now + 60_000, token, now + 60_000, now)
      .run();
  });

  afterEach(async () => mf.dispose());

  async function runCapture(
    changeDuringTranscription?: () => Promise<void>,
    fence: { ownerId: string; messageId: string; fixedOwnerId?: string; leaseToken?: string } = {
      ownerId,
      messageId,
      leaseToken: token,
    },
    transcript = 'Transcribed note',
    routeText?: RouteDiaryText,
  ) {
    const replies: string[] = [];
    lastReplies = replies;
    await Effect.runPromise(
      capture(
        {
          channel: 'telegram',
          id: fence.messageId,
          userId: ownerId,
          text: '',
          sentAt: Date.now(),
          localDay: '2026-12-01',
        },
        { size: 1, download: async () => new Uint8Array([1]) },
        {},
        async (text) => {
          replies.push(text);
        },
        async () => {
          await changeDuringTranscription?.();
          return transcript;
        },
        routeText,
      ).pipe(Effect.provide(cloudflareDiary(db, fence))),
    );
    return replies;
  }

  async function expectNoCapture() {
    expect(await db.prepare('SELECT * FROM diary').all()).toMatchObject({ results: [] });
    expect(await db.prepare('SELECT * FROM daily_note_days').all()).toMatchObject({ results: [] });
  }

  it.each(['skip', 'reply'] as const)(
    'claims an explicit %s decision once without saving a note',
    async (action) => {
      let sent = 0;
      const route: RouteDiaryText = async () =>
        action === 'skip'
          ? { action: 'skip' }
          : {
              action: 'reply',
              send: async () => {
                sent += 1;
              },
            };
      await runCapture(undefined, undefined, undefined, route);
      expect(await db.prepare('SELECT status,job_json FROM voice_deferred_jobs').first()).toEqual({
        status: 'done',
        job_json: null,
      });
      await expect(runCapture(undefined, undefined, undefined, route)).rejects.toMatchObject({
        _tag: 'StorageFailure',
      });
      expect(sent).toBe(action === 'reply' ? 1 : 0);
      expect(lastReplies).toEqual([]);
      await expectNoCapture();
    },
  );

  it('keeps the vocal job retryable if preparing a read reply fails before the terminal claim', async () => {
    await expect(
      runCapture(undefined, undefined, undefined, async () => {
        throw new Error('D1 list transient');
      }),
    ).rejects.toMatchObject({ _tag: 'StorageFailure' });
    expect(await db.prepare('SELECT status FROM voice_deferred_jobs').first('status')).toBe('pending');
    expect(lastReplies).toEqual([]);

    const sent: string[] = [];
    await runCapture(undefined, undefined, undefined, async () => async () => {
      sent.push('Diario di oggi');
    });
    expect(await db.prepare('SELECT status FROM voice_deferred_jobs').first('status')).toBe('done');
    expect(sent).toEqual(['Diario di oggi']);
    await expectNoCapture();
  });

  it('rejects a replaced lease after transcription without saving, dirtying, or replying', async () => {
    await expect(
      runCapture(async () => {
        await db
          .prepare(
            'UPDATE voice_deferred_jobs SET lease_token=?,lease_until=? WHERE owner_id=? AND message_id=?',
          )
          .bind('lease-replacement', Date.now() + 60_000, ownerId, messageId)
          .run();
      }),
    ).rejects.toMatchObject({ _tag: 'StorageFailure' });
    await expectNoCapture();
    expect(lastReplies).toEqual([]);
  });

  it('rejects an owner change after transcription without saving, dirtying, or replying', async () => {
    await expect(
      runCapture(async () => {
        await db.prepare("UPDATE test_owners SET user_id=? WHERE channel='telegram'").bind('new-owner').run();
      }),
    ).rejects.toMatchObject({ _tag: 'StorageFailure' });
    await expectNoCapture();
    expect(lastReplies).toEqual([]);
  });

  it('saves, dirties the daily note, and replies with the current owner and lease', async () => {
    const replies = await runCapture();
    expect(
      await db.prepare('SELECT owner,text FROM diary WHERE message_id=?').bind(messageId).first(),
    ).toEqual({
      owner: ownerId,
      text: 'Transcribed note',
    });
    expect(
      await db
        .prepare('SELECT input_version FROM daily_note_days WHERE owner_id=? AND local_day=?')
        .bind(ownerId, '2026-12-01')
        .first(),
    ).toEqual({ input_version: 1 });
    expect(replies).toEqual(['Annotazione salvata.']);
  });

  it('does not claim an existing pending receipt after its lease is replaced', async () => {
    await db
      .prepare(`INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day)
      VALUES ('telegram',?,?,?, ?,?)`)
      .bind(messageId, ownerId, 'Already saved', Date.now(), '2026-12-01')
      .run();
    await db
      .prepare('UPDATE voice_deferred_jobs SET lease_token=? WHERE owner_id=? AND message_id=?')
      .bind('lease-replacement', ownerId, messageId)
      .run();
    const replies: string[] = [];

    await expect(
      Effect.runPromise(
        capture(
          { channel: 'telegram', id: messageId, userId: ownerId, text: '' },
          { size: 1, download: async () => new Uint8Array([1]) },
          {},
          async (text) => {
            replies.push(text);
          },
          async () => 'unused',
        ).pipe(Effect.provide(cloudflareDiary(db, { ownerId, messageId, leaseToken: token }))),
      ),
    ).rejects.toMatchObject({ _tag: 'StorageFailure' });

    expect(await db.prepare('SELECT receipt FROM diary WHERE message_id=?').bind(messageId).first()).toEqual({
      receipt: 'pending',
    });
    expect(replies).toEqual([]);
  });

  it('saves healthy lease-less queue voice once and keeps duplicate receipt behavior', async () => {
    await db
      .prepare('DELETE FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
      .bind(ownerId, messageId)
      .run();
    const fence = { ownerId, messageId };
    expect(await runCapture(undefined, fence)).toEqual(['Annotazione salvata.']);
    expect(await runCapture(undefined, fence)).toEqual([]);
    expect(
      await db.prepare('SELECT COUNT(*) AS count FROM diary WHERE message_id=?').bind(messageId).first(),
    ).toEqual({ count: 1 });
    expect(
      await db
        .prepare('SELECT input_version FROM daily_note_days WHERE owner_id=? AND local_day=?')
        .bind(ownerId, '2026-12-01')
        .first(),
    ).toEqual({ input_version: 1 });
  });

  it('rejects a mismatched fixed owner without falling back to the paired owner', async () => {
    await db
      .prepare('DELETE FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
      .bind(ownerId, messageId)
      .run();
    await expect(
      runCapture(undefined, { ownerId, messageId, fixedOwnerId: 'other-owner' }),
    ).rejects.toMatchObject({ _tag: 'StorageFailure' });
    await expectNoCapture();
    expect(lastReplies).toEqual([]);
  });

  it('claims empty transcript feedback once and does not send it for a stale attempt', async () => {
    const replies = await runCapture(undefined, { ownerId, messageId, leaseToken: token }, '');
    expect(replies).toEqual(['Non ho rilevato parole nel vocale. Puoi riprovare o scrivermi.']);
    expect(
      await db
        .prepare('SELECT status,job_json FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
        .bind(ownerId, messageId)
        .first(),
    ).toEqual({ status: 'done', job_json: null });
    expect(await runCapture(undefined, { ownerId, messageId, leaseToken: token }, '')).toEqual([]);

    const staleMessageId = `${ownerId}:voice-stale-empty`;
    await db
      .prepare(`INSERT INTO voice_deferred_jobs
      (owner_id,message_id,job_json,status,next_attempt_at,expires_at,lease_token,lease_until,created_at)
      VALUES (?,?, '{}','pending',?,?,?,?,?)`)
      .bind(
        ownerId,
        staleMessageId,
        Date.now(),
        Date.now() + 60_000,
        'stale-empty-token',
        Date.now() + 60_000,
        Date.now(),
      )
      .run();
    await expect(
      runCapture(
        async () => {
          await db
            .prepare('UPDATE voice_deferred_jobs SET lease_token=? WHERE owner_id=? AND message_id=?')
            .bind('replacement-token', ownerId, staleMessageId)
            .run();
        },
        { ownerId, messageId: staleMessageId, leaseToken: 'stale-empty-token' },
        '',
      ),
    ).resolves.toEqual([]);
    expect(
      await db.prepare('SELECT * FROM diary WHERE message_id=?').bind(staleMessageId).first(),
    ).toBeNull();
    expect(lastReplies).toEqual([]);
  });
});
