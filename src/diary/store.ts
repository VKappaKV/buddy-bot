import { Context, Effect, Layer, Schema } from 'effect';
import type { ExecutionTrace } from '../execution-log.ts';
import { voiceWriteGuard, createVoiceCaptureFence, type VoiceFence } from '../voice/fence.ts';
import type { Channel, DiaryMessage, MessageKey, Receipt } from './message.ts';
import { writeDiaryBatch, type DiarySourceWrite } from './write.ts';

export class StorageFailure extends Schema.TaggedError<StorageFailure>()('StorageFailure', {
  cause: Schema.Defect(),
}) {}

export class DiaryStorage extends Context.Service<
  DiaryStorage,
  {
    owner(channel: Channel): Effect.Effect<string | null, StorageFailure>;
    pair(channel: Channel, userId: string): Effect.Effect<boolean, StorageFailure>;
    captureState(
      message: DiaryMessage,
      fixedOwner?: string,
    ): Effect.Effect<'new' | 'existing' | 'ignore', StorageFailure>;
    checkVoiceAuthority(message: MessageKey & { userId: string }): Effect.Effect<void, StorageFailure>;
    claimVoiceDiagnostic(message: MessageKey & { userId: string }): Effect.Effect<boolean, StorageFailure>;
    saveAndClaimReceipt(message: DiaryMessage, text?: string): Effect.Effect<boolean, StorageFailure>;
    listDay(input: {
      channel: 'telegram';
      userId: string;
      localDay: string;
      after?: { sentAt: number; messageId: string };
    }): Effect.Effect<Array<{ messageId: string; sentAt: number; text: string }>, StorageFailure>;
    finishReceipt(message: MessageKey, status: Receipt): Effect.Effect<void, StorageFailure>;
  }
>()('buddy-bot/DiaryStorage') {}

export const storage = <A>(use: () => Promise<A>) =>
  Effect.tryPromise({ try: use, catch: (cause) => new StorageFailure({ cause }) });

export function cloudflareDiary(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  voice?: VoiceFence,
  trace?: ExecutionTrace,
) {
  const fence = createVoiceCaptureFence(db, voice);
  return Layer.succeed(DiaryStorage, {
    owner: (channel) =>
      storage(() =>
        db.prepare('SELECT user_id FROM test_owners WHERE channel=?').bind(channel).first<string>('user_id'),
      ),
    pair: (channel, userId) =>
      storage(async () => {
        const result = await db
          .prepare('INSERT OR IGNORE INTO test_owners (channel,user_id) VALUES (?,?)')
          .bind(channel, userId)
          .run();
        return Boolean(result.meta.changes);
      }),
    captureState: ({ channel, id, userId }, fixedOwner) =>
      storage(async () => {
        const paired = fixedOwner === undefined;
        if (!paired && userId !== fixedOwner) return 'ignore';
        const ownerCheck = paired
          ? ' WHERE EXISTS (SELECT 1 FROM test_owners WHERE channel=? AND user_id=?)'
          : '';
        const row = await db
          .prepare(
            `SELECT (SELECT receipt FROM diary WHERE channel=? AND message_id=?) AS receipt${ownerCheck}`,
          )
          .bind(channel, id, ...(paired ? [channel, userId] : []))
          .first<{ receipt: string | null }>();
        if (!row) return 'ignore';
        if (row.receipt === null) return 'new';
        // Queued deliveries must still prove voice authority on replay.
        return voice || row.receipt === 'pending' ? 'existing' : 'ignore';
      }),
    checkVoiceAuthority: (message) =>
      storage(async () => {
        if (voice && !(await fence.authority(Date.now(), message).first()))
          throw new Error('Voice authority unavailable');
      }),
    claimVoiceDiagnostic: (message) => storage(() => fence.claimDiagnostic(message, Date.now())),
    saveAndClaimReceipt: (message, text) =>
      storage(async () => {
        const { channel, id, userId, sentAt, localDay } = message;
        const now = Date.now();
        const writes = voice ? [fence.authority(now, message)] : [];
        let sourceWrite: DiarySourceWrite | undefined;
        if (text !== undefined) {
          const guard = voiceWriteGuard(voice, now, message);
          const entry = db
            .prepare(`INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day)
               SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql} ON CONFLICT(channel,message_id) DO NOTHING`)
            .bind(channel, id, userId, text, sentAt ?? null, localDay ?? null, ...guard.values);
          sourceWrite = {
            statement: entry,
            ...(channel === 'telegram' && localDay ? { day: { ownerId: userId, localDay } } : {}),
          };
        }
        const guard = voiceWriteGuard(voice, now);
        const claim = db
          .prepare(
            `UPDATE diary SET receipt='sending' WHERE channel=? AND message_id=? AND owner=? AND receipt='pending'${guard.sql}`,
          )
          .bind(channel, id, userId, ...guard.values);
        const save = () => writeDiaryBatch(db, { before: writes, sourceWrite, after: [claim] });
        const results = await (trace ? trace.measure('Scrittura diario', save) : save());
        if (voice && !results[0]?.results?.length) throw new Error('Voice authority unavailable');
        return Boolean(results.at(-1)?.meta.changes);
      }),
    listDay: ({ channel, userId, localDay, after }) =>
      storage(async () => {
        const cursor = after ? ' AND (sent_at>? OR (sent_at=? AND message_id>?))' : '';
        const values = after ? [after.sentAt, after.sentAt, after.messageId] : [];
        const rows = await db
          .prepare(
            `SELECT message_id, sent_at, text FROM diary WHERE channel=? AND owner=? AND local_day=? AND sent_at IS NOT NULL${cursor} ORDER BY sent_at ASC, message_id ASC LIMIT 6`,
          )
          .bind(channel, userId, localDay, ...values)
          .all<{ message_id: string; sent_at: number; text: string }>();
        return rows.results.map(({ message_id, sent_at, text }) => ({
          messageId: message_id,
          sentAt: sent_at,
          text,
        }));
      }),
    finishReceipt: ({ channel, id }, status) =>
      storage(async () => {
        await db
          .prepare('UPDATE diary SET receipt=? WHERE channel=? AND message_id=?')
          .bind(status, channel, id)
          .run();
      }),
  });
}
