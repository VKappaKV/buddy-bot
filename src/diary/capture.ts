import { isCalendarDay } from '../calendar.ts';
import type { ExecutionTrace } from '../execution-log.ts';
import { Context, Effect, Layer, Schema } from 'effect';
import { createDailyNoteStore } from '../daily/note/store.ts';
import { TelegramVoiceUnavailable } from '../voice/job.ts';
import { voiceWriteGuard, type VoiceFence } from '../voice/fence.ts';

const Incoming = Schema.Struct({
  channel: Schema.Literals(['telegram', 'whatsapp']),
  id: Schema.NonEmptyString,
  userId: Schema.NonEmptyString,
  text: Schema.String,
  sentAt: Schema.optionalKey(Schema.Number),
  localDay: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
});

type Channel = typeof Incoming.Type.channel;
type MessageKey = Pick<typeof Incoming.Type, 'channel' | 'id'>;
type Receipt = 'sent' | 'unknown';
type Voice = {
  size?: number;
  download?: () => Promise<Uint8Array | ArrayBuffer>;
};
type Transcribe = (bytes: Uint8Array) => Promise<string>;
export type RouteDiaryText = (message: typeof Incoming.Type) => Promise<(() => Promise<unknown>) | undefined>;

class StorageFailure extends Schema.TaggedError<StorageFailure>()('StorageFailure', {
  cause: Schema.Defect(),
}) {}

class VoiceFailure extends Schema.TaggedError<VoiceFailure>()('VoiceFailure', {
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

class TerminalVoiceUnavailable extends Schema.TaggedError<TerminalVoiceUnavailable>()(
  'TerminalVoiceUnavailable',
  {},
) {}

class ReplyFailure extends Schema.TaggedError<ReplyFailure>()('ReplyFailure', {
  cause: Schema.Defect(),
}) {}

class DiaryStorage extends Context.Service<
  DiaryStorage,
  {
    owner(channel: Channel): Effect.Effect<string | null, StorageFailure>;
    pair(channel: Channel, userId: string): Effect.Effect<boolean, StorageFailure>;
    captureState(
      message: typeof Incoming.Type,
      fixedOwner?: string,
    ): Effect.Effect<'new' | 'existing' | 'ignore', StorageFailure>;
    checkVoiceAuthority(message: MessageKey & { userId: string }): Effect.Effect<void, StorageFailure>;
    claimVoiceDiagnostic(message: MessageKey & { userId: string }): Effect.Effect<boolean, StorageFailure>;
    saveAndClaimReceipt(message: typeof Incoming.Type, text?: string): Effect.Effect<boolean, StorageFailure>;
    listDay(input: {
      channel: 'telegram';
      userId: string;
      localDay: string;
      after?: { sentAt: number; messageId: string };
    }): Effect.Effect<Array<{ messageId: string; sentAt: number; text: string }>, StorageFailure>;
    finishReceipt(message: MessageKey, status: Receipt): Effect.Effect<void, StorageFailure>;
  }
>()('buddy-bot/DiaryStorage') {}

const storage = <A>(use: () => Promise<A>) =>
  Effect.tryPromise({ try: use, catch: (cause) => new StorageFailure({ cause }) });

export function cloudflareDiary(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  voice?: VoiceFence,
  trace?: ExecutionTrace,
) {
  const dailyNotes = createDailyNoteStore(db);
  const voiceAuthority = (now: number, candidate: { channel: Channel; id: string; userId: string }) => {
    const guard = voiceWriteGuard(voice, now, candidate);
    return db.prepare(`SELECT 1 WHERE 1=1${guard.sql}`).bind(...guard.values);
  };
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
        if (voice && !(await voiceAuthority(Date.now(), message).first()))
          throw new Error('Voice authority unavailable');
      }),
    claimVoiceDiagnostic: ({ channel, id, userId }) =>
      storage(async () => {
        if (!voice) return true;
        const now = Date.now();
        const candidate = { channel, id, userId };
        const guard = voiceWriteGuard(voice, now, candidate);
        const claim =
          voice.leaseToken === undefined
            ? db
                .prepare(`INSERT INTO voice_deferred_jobs
              (owner_id,message_id,job_json,status,next_attempt_at,expires_at,lease_token,lease_until,created_at)
              SELECT ?,?,NULL,'done',?,?,NULL,NULL,? WHERE 1=1${guard.sql}
                AND NOT EXISTS (SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?)
              ON CONFLICT(owner_id,message_id) DO NOTHING`)
                .bind(voice.ownerId, voice.messageId, now, now, now, ...guard.values, id, userId)
            : db
                .prepare(`UPDATE voice_deferred_jobs SET status='done',job_json=NULL,lease_token=NULL,lease_until=NULL
              WHERE owner_id=? AND message_id=? AND status='pending' AND lease_token=? AND lease_until>? AND expires_at>?${guard.sql}
                AND NOT EXISTS (SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?)`)
                .bind(
                  voice.ownerId,
                  voice.messageId,
                  voice.leaseToken,
                  now,
                  now,
                  ...guard.values,
                  id,
                  userId,
                );
        const result = await claim.run();
        return Boolean(result.meta.changes);
      }),
    saveAndClaimReceipt: (message, text) =>
      storage(async () => {
        const { channel, id, userId, sentAt, localDay } = message;
        const now = Date.now();
        const writes = voice ? [voiceAuthority(now, message)] : [];
        if (text !== undefined) {
          const guard = voiceWriteGuard(voice, now, message);
          const entry = db
            .prepare(`INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day)
               SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql} ON CONFLICT(channel,message_id) DO NOTHING`)
            .bind(channel, id, userId, text, sentAt ?? null, localDay ?? null, ...guard.values);
          writes.push(entry);
          // dirtyStatement uses changes() from the immediately preceding insert.
          const dayChanged =
            channel === 'telegram' && localDay ? dailyNotes.dirtyStatement(userId, localDay) : null;
          if (dayChanged) writes.push(dayChanged);
        }
        const guard = voiceWriteGuard(voice, now);
        const claim = db
          .prepare(
            `UPDATE diary SET receipt='sending' WHERE channel=? AND message_id=? AND owner=? AND receipt='pending'${guard.sql}`,
          )
          .bind(channel, id, userId, ...guard.values);
        const save = () => db.batch([...writes, claim]);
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

const audioLimit = 1024 * 1024;

export const capture = Effect.fn('capture')(function* (
  input: unknown,
  voice: Voice | undefined,
  policy: { testUser?: string; pairCode?: string },
  reply: (text: string) => Promise<unknown>,
  transcribe: Transcribe,
  routeText?: RouteDiaryText,
) {
  const message = yield* Schema.decodeUnknownEffect(Incoming)(input);
  if (
    (message.sentAt === undefined) !== (message.localDay === undefined) ||
    (message.channel !== 'telegram' && message.sentAt !== undefined) ||
    (message.sentAt !== undefined && (!Number.isSafeInteger(message.sentAt) || message.sentAt < 0)) ||
    (message.localDay !== undefined && !isCalendarDay(message.localDay))
  ) {
    return;
  }
  const diary = yield* DiaryStorage;
  const respond = (text: string) =>
    Effect.tryPromise({ try: () => reply(text), catch: (cause) => new ReplyFailure({ cause }) });

  if (policy.pairCode && message.text.trim() === policy.pairCode) {
    const user = policy.testUser ?? (yield* diary.owner(message.channel));
    if (user && user !== message.userId) return;
    if (yield* diary.pair(message.channel, message.userId)) yield* respond('Canale di test collegato.');
    return;
  }
  if (!message.text.trim() && !voice) return;
  const state = yield* diary.captureState(message, policy.testUser);
  if (state === 'ignore') return;

  let text = message.text;
  if (state === 'new') {
    if (voice) {
      const download = voice.download;
      if (!download || (voice.size ?? 0) > audioLimit) return yield* new VoiceFailure({});
      const diagnoseVoice = (feedback: string) =>
        diary
          .claimVoiceDiagnostic(message)
          .pipe(Effect.flatMap((claimed) => (claimed ? respond(feedback).pipe(Effect.ignore) : Effect.void)));
      const bytes = yield* Effect.tryPromise({
        try: download,
        catch: (cause) =>
          cause instanceof TelegramVoiceUnavailable
            ? new TerminalVoiceUnavailable({})
            : new VoiceFailure({ cause }),
      }).pipe(
        Effect.catchTag('TerminalVoiceUnavailable', () =>
          diagnoseVoice('Non riesco più a scaricare quel vocale. Inviamelo di nuovo oppure scrivimi.').pipe(
            Effect.as(undefined),
          ),
        ),
      );
      if (bytes === undefined) return;
      if (!bytes.byteLength || bytes.byteLength > audioLimit) return yield* new VoiceFailure({});
      const transcript = yield* Effect.tryPromise({
        try: () => transcribe(new Uint8Array(bytes)),
        catch: (cause) => new VoiceFailure({ cause }),
      });
      if (!transcript.trim()) {
        yield* diagnoseVoice('Non ho rilevato parole nel vocale. Puoi riprovare o scrivermi.');
        return;
      }
      text = [text.trim(), transcript.trim()].filter(Boolean).join('\n');
    }
    if (routeText) {
      if (voice) yield* diary.checkVoiceAuthority(message);
      const replyToIntent = yield* storage(() => routeText({ ...message, text }));
      if (replyToIntent) {
        if (!voice || (yield* diary.claimVoiceDiagnostic(message))) {
          yield* Effect.tryPromise({ try: replyToIntent, catch: (cause) => new ReplyFailure({ cause }) });
        }
        return;
      }
    }
  }

  const receipt = yield* diary.saveAndClaimReceipt(message, state === 'new' ? text : undefined);
  if (!receipt) return;
  // An ambiguous provider failure must not trigger a second confirmation.
  const status = yield* respond('Annotazione salvata.').pipe(
    Effect.match({ onFailure: (): Receipt => 'unknown', onSuccess: (): Receipt => 'sent' }),
  );
  yield* diary.finishReceipt(message, status);
});

export const listDiaryDay = Effect.fn('listDiaryDay')(function* (
  input: {
    channel: 'telegram';
    userId: string;
    localDay: string;
    after?: { sentAt: number; messageId: string };
  },
  policy: { testUser?: string; pairCode?: string },
) {
  const diary = yield* DiaryStorage;
  const user = policy.testUser ?? (yield* diary.owner(input.channel));
  if (input.userId !== user) return undefined;
  const rows = yield* diary.listDay(input);
  const hasMore = rows.length > 5;
  const entries = rows.slice(0, 5);
  const last = entries.at(-1);
  return {
    entries,
    ...(hasMore && last ? { next: { sentAt: last.sentAt, messageId: last.messageId } } : {}),
  };
});
