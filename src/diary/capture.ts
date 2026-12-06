import { isCalendarDay } from '../calendar.ts';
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
    exists(message: MessageKey): Effect.Effect<boolean, StorageFailure>;
    checkVoiceAuthority(message: MessageKey & { userId: string }): Effect.Effect<void, StorageFailure>;
    claimVoiceDiagnostic(message: MessageKey & { userId: string }): Effect.Effect<boolean, StorageFailure>;
    save(
      message: MessageKey & { userId: string; text: string; sentAt?: number; localDay?: string },
    ): Effect.Effect<void, StorageFailure>;
    listDay(input: {
      channel: 'telegram';
      userId: string;
      localDay: string;
      after?: { sentAt: number; messageId: string };
    }): Effect.Effect<Array<{ messageId: string; sentAt: number; text: string }>, StorageFailure>;
    claimReceipt(message: MessageKey): Effect.Effect<boolean, StorageFailure>;
    finishReceipt(message: MessageKey, status: Receipt): Effect.Effect<void, StorageFailure>;
  }
>()('buddy-bot/DiaryStorage') {}

const storage = <A>(use: () => Promise<A>) =>
  Effect.tryPromise({ try: use, catch: (cause) => new StorageFailure({ cause }) });

export function cloudflareDiary(db: Pick<D1Database, 'prepare' | 'batch'>, voice?: VoiceFence) {
  const dailyNotes = createDailyNoteStore(db);
  const voiceAuthority = (now: number, candidate: { channel: Channel; id: string; userId: string }) => {
    const guard = voiceWriteGuard(voice, now, candidate);
    return db.prepare(`SELECT 1 WHERE 1=1${guard.sql}`).bind(...guard.values);
  };
  async function writeEntry(
    statement: D1PreparedStatement,
    after?: D1PreparedStatement | null,
    candidate?: { channel: Channel; id: string; userId: string },
  ) {
    const writes = after ? [statement, after] : [statement];
    if (!voice) return after ? (await db.batch(writes))[0] : statement.run();
    const proof = voiceAuthority(
      Date.now(),
      candidate ?? {
        channel: 'telegram',
        id: voice.messageId,
        userId: voice.ownerId,
      },
    );
    const [authority, result] = await db.batch([proof, ...writes]);
    if (!authority?.results?.length) throw new Error('Voice authority unavailable');
    return result;
  }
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
    exists: ({ channel, id }) =>
      storage(async () =>
        Boolean(
          await db.prepare('SELECT 1 FROM diary WHERE channel=? AND message_id=?').bind(channel, id).first(),
        ),
      ),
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
    save: ({ channel, id, userId, text, sentAt, localDay }) =>
      storage(async () => {
        const candidate = { channel, id, userId };
        const guard = voiceWriteGuard(voice, Date.now(), candidate);
        const entry = db
          .prepare(`INSERT INTO diary (channel,message_id,owner,text,sent_at,local_day)
               SELECT ?,?,?,?,?,? WHERE 1=1${guard.sql} ON CONFLICT(channel,message_id) DO NOTHING`)
          .bind(channel, id, userId, text, sentAt ?? null, localDay ?? null, ...guard.values);
        const dayChanged =
          channel === 'telegram' && localDay ? dailyNotes.dirtyStatement(userId, localDay) : null;
        await writeEntry(entry, dayChanged, candidate);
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
    claimReceipt: ({ channel, id }) =>
      storage(async () => {
        const guard = voiceWriteGuard(voice, Date.now());
        const update = db
          .prepare(
            `UPDATE diary SET receipt='sending' WHERE channel=? AND message_id=? AND receipt='pending'${guard.sql}`,
          )
          .bind(channel, id, ...guard.values);
        return Boolean((await writeEntry(update))?.meta?.changes);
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
  const user = policy.testUser ?? (yield* diary.owner(message.channel));
  const respond = (text: string) =>
    Effect.tryPromise({ try: () => reply(text), catch: (cause) => new ReplyFailure({ cause }) });

  if (policy.pairCode && message.text.trim() === policy.pairCode) {
    if (user && user !== message.userId) return;
    if (yield* diary.pair(message.channel, message.userId)) yield* respond('Canale di test collegato.');
    return;
  }
  if (message.userId !== user || (!message.text.trim() && !voice)) return;

  if (!(yield* diary.exists(message))) {
    let text = message.text;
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
    yield* diary.save({ ...message, text });
  }

  const receipt = yield* diary.claimReceipt(message);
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
