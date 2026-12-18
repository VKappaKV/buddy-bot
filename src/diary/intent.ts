import { Option, Schema } from 'effect';
import { dayMs, isCalendarDay } from '../calendar.ts';
import { cancelBody, readProviderBody, withinProviderDeadline } from '../provider-body.ts';
import { voiceWriteGuard, type VoiceFence } from '../voice/fence.ts';

export const diaryIntents = ['save', 'today', 'clarify', 'tasks'] as const;
const diaryIntent = Schema.Literals(diaryIntents);
const decodeClassifierResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ intent: diaryIntent })),
  { onExcessProperty: 'error' },
);
export type DiaryIntent = typeof diaryIntent.Type;
export type DiaryChoice = 'save' | 'today';
type IntentIdentity = {
  ownerId: string;
  messageId: string;
  createdAt: number;
  expiresAt: number;
};
type ClarificationPayload = { text: string; sentAt?: number; localDay?: string };
type NoPayload = { text?: never; sentAt?: never; localDay?: never };
export type DiaryIntentRecord = IntentIdentity &
  (
    | ({ intent: Exclude<DiaryIntent, 'clarify'>; choice?: never } & NoPayload)
    | ({ intent: 'clarify'; choice: 'today' } & NoPayload)
    | ({ intent: 'clarify'; choice?: 'save' } & (ClarificationPayload | NoPayload))
  );
export type DiaryIntentChoiceResult =
  | { accepted: false; record: DiaryIntentRecord | null; payload?: never }
  | { accepted: true; record: DiaryIntentRecord; payload?: ClarificationPayload };
export type DiaryIntentStore = {
  getOrCreate(input: {
    ownerId: string;
    messageId: string;
    intent: DiaryIntent;
    voiceFence?: VoiceFence;
    text?: string;
    sentAt?: number;
    localDay?: string;
    now?: number;
  }): Promise<DiaryIntentRecord | null>;
  read(ownerId: string, messageId: string, now?: number): Promise<DiaryIntentRecord | null>;
  choose(input: {
    ownerId: string;
    messageId: string;
    choice: DiaryChoice;
    now?: number;
  }): Promise<DiaryIntentChoiceResult>;
  completeSave(ownerId: string, messageId: string): Promise<boolean>;
  cleanupExpired(now: number, limit: number): Promise<number>;
};

const maxTextLength = 16_000;
const clarifyWindow = dayMs;
const isChoice = (value: unknown): value is DiaryChoice => value === 'save' || value === 'today';

/** Any classifier failure or malformed/oversized response is a clarification. */
export async function classifyDiaryIntent(
  text: string,
  classifier?: Pick<Fetcher, 'fetch'>,
  timeoutMs = 1_500,
  onFailure?: () => void,
): Promise<DiaryIntent> {
  if (!text.trim() || text.length > maxTextLength || !classifier) return 'clarify';
  try {
    const intent = await withinProviderDeadline(
      Math.min(Math.max(timeoutMs, 1), 5_000),
      async (signal): Promise<DiaryIntent | undefined> => {
        const response = await classifier.fetch('https://diary-intent.internal/classify', {
          method: 'POST',
          redirect: 'manual',
          signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        if (!response.ok || response.status >= 300 || signal.aborted) {
          cancelBody(response.body);
          return undefined;
        }
        const bytes = await readProviderBody(response.body, 1_024, signal);
        if (!bytes) return undefined;
        const parsed = decodeClassifierResponse(new TextDecoder().decode(bytes));
        return Option.isSome(parsed) ? parsed.value.intent : undefined;
      },
    );
    if (intent) return intent;
  } catch {
    // Transport errors and deadlines use the same safe fallback as malformed output.
  }
  try {
    onFailure?.();
  } catch {
    // Diagnostic callbacks must not turn a safe fallback into a delivery failure.
  }
  return 'clarify';
}

const storedIntent = Schema.Struct({
  owner_id: Schema.NonEmptyString,
  message_id: Schema.NonEmptyString,
  intent: diaryIntent,
  choice: Schema.NullOr(Schema.Literals(['save', 'today'])),
  text_payload: Schema.NullOr(Schema.String.check(Schema.isMaxLength(maxTextLength))),
  sent_at: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  local_day: Schema.NullOr(Schema.String.check(Schema.makeFilter(isCalendarDay))),
  created_at: Schema.Int,
  expires_at: Schema.Int,
}).check(Schema.makeFilter((row) => row.expires_at >= row.created_at));
type Row = typeof storedIntent.Type;
const decodeIntentRow = Schema.decodeUnknownOption(storedIntent);
function validatedRow(value: unknown): Row | null {
  const row = decodeIntentRow(value);
  return Option.isSome(row) ? row.value : null;
}
function fromRow(row: Row, now: number): DiaryIntentRecord {
  const identity = {
    ownerId: row.owner_id,
    messageId: row.message_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
  if (row.intent !== 'clarify') return { ...identity, intent: row.intent };
  if (row.choice === 'today') return { ...identity, intent: 'clarify', choice: 'today' };
  const payloadVisible = row.choice === 'save' || row.expires_at > now;
  const clarification = {
    ...identity,
    intent: 'clarify' as const,
    ...(row.choice === 'save' ? { choice: row.choice } : {}),
  };
  if (!payloadVisible || row.text_payload === null) return clarification;
  return {
    ...clarification,
    text: row.text_payload,
    ...(row.sent_at === null ? {} : { sentAt: row.sent_at }),
    ...(row.local_day === null ? {} : { localDay: row.local_day }),
  };
}

// Read both receipts in one round trip. A beta conversation must stay out of
// the journal on webhook replay, including after the beta has been disabled.
export async function readTelegramRoute(db: D1Database, ownerId: string, messageId: string) {
  const row = await db
    .prepare(`SELECT d.*, b.kind AS turn
    FROM (SELECT ? AS owner_id, ? AS message_id) AS m
    LEFT JOIN diary_intents d USING(owner_id,message_id)
    LEFT JOIN buddy_turns b USING(owner_id,message_id)`)
    .bind(ownerId, messageId)
    .first<{ turn: string | null }>();
  const record = validatedRow(row);
  return { record: record && fromRow(record, Date.now()), turn: row?.turn };
}

export function createDiaryIntentStore(db: Pick<D1Database, 'prepare'>): DiaryIntentStore {
  const columns = 'owner_id,message_id,intent,choice,text_payload,sent_at,local_day,created_at,expires_at';
  const readRow = async (ownerId: string, messageId: string) =>
    validatedRow(
      await db
        .prepare(`SELECT ${columns} FROM diary_intents WHERE owner_id=? AND message_id=?`)
        .bind(ownerId, messageId)
        .first<unknown>(),
    );
  return {
    async getOrCreate(input) {
      const now = input.now ?? Date.now();
      if (
        !input.ownerId ||
        !input.messageId ||
        !diaryIntents.includes(input.intent) ||
        !Number.isSafeInteger(now)
      )
        return null;
      const text = input.intent === 'clarify' ? input.text : undefined;
      if (text !== undefined && (typeof text !== 'string' || text.length > maxTextLength)) return null;
      if (input.intent === 'clarify' && (typeof text !== 'string' || !text.trim())) return null;
      if (input.sentAt !== undefined && (!Number.isSafeInteger(input.sentAt) || input.sentAt < 0))
        return null;
      if (input.localDay !== undefined && !isCalendarDay(input.localDay)) return null;
      const expiresAt = input.intent === 'clarify' ? now + clarifyWindow : 253_402_300_799_999;
      const guard = voiceWriteGuard(input.voiceFence, now, {
        channel: 'telegram',
        id: input.messageId,
        userId: input.ownerId,
      });
      const inserted = validatedRow(
        await db
          .prepare(
            `INSERT OR IGNORE INTO diary_intents (owner_id,message_id,intent,text_payload,sent_at,local_day,created_at,expires_at) SELECT ?,?,?,?,?,?,?,? WHERE 1=1${guard.sql} RETURNING ${columns}`,
          )
          .bind(
            input.ownerId,
            input.messageId,
            input.intent,
            text ?? null,
            input.sentAt ?? null,
            input.localDay ?? null,
            now,
            expiresAt,
            ...guard.values,
          )
          .first<unknown>(),
      );
      const row = inserted ?? (await readRow(input.ownerId, input.messageId));
      return row ? fromRow(row, now) : null;
    },
    async read(ownerId, messageId, now = Date.now()) {
      if (!ownerId || !messageId || !Number.isSafeInteger(now)) return null;
      const row = await readRow(ownerId, messageId);
      return row ? fromRow(row, now) : null;
    },
    async choose(input): Promise<DiaryIntentChoiceResult> {
      const now = input.now ?? Date.now();
      if (!input.ownerId || !input.messageId || !isChoice(input.choice) || !Number.isSafeInteger(now))
        return { accepted: false, record: null };
      const updated = validatedRow(
        await db
          .prepare(
            `UPDATE diary_intents SET choice=?,text_payload=CASE WHEN ?='today' THEN NULL ELSE text_payload END,sent_at=CASE WHEN ?='today' THEN NULL ELSE sent_at END,local_day=CASE WHEN ?='today' THEN NULL ELSE local_day END WHERE owner_id=? AND message_id=? AND intent='clarify' AND expires_at>? AND choice IS NULL RETURNING ${columns}`,
          )
          .bind(input.choice, input.choice, input.choice, input.choice, input.ownerId, input.messageId, now)
          .first<unknown>(),
      );
      const row = updated ?? (await readRow(input.ownerId, input.messageId));
      if (!row) return { accepted: false, record: null };
      const sameChoice = row.intent === 'clarify' && row.choice === input.choice;
      if (!sameChoice) return { accepted: false, record: fromRow(row, now) };
      const payload =
        row.choice === 'save' && row.text_payload !== null
          ? {
              text: row.text_payload,
              ...(row.sent_at !== null ? { sentAt: row.sent_at } : {}),
              ...(row.local_day !== null ? { localDay: row.local_day } : {}),
            }
          : undefined;
      return {
        accepted: true,
        record: fromRow(row, now),
        ...(payload ? { payload } : {}),
      };
    },
    async completeSave(ownerId, messageId) {
      if (!ownerId || !messageId) return false;
      const result = await db
        .prepare(
          "UPDATE diary_intents SET text_payload=NULL,sent_at=NULL,local_day=NULL WHERE owner_id=? AND message_id=? AND intent='clarify' AND choice='save' AND text_payload IS NOT NULL",
        )
        .bind(ownerId, messageId)
        .run();
      return Boolean(result.meta.changes);
    },
    async cleanupExpired(now, limit) {
      const take = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 0;
      if (!Number.isSafeInteger(now) || !take) return 0;
      const result = await db
        .prepare(
          'UPDATE diary_intents SET text_payload=NULL,sent_at=NULL,local_day=NULL WHERE rowid IN (SELECT rowid FROM diary_intents WHERE expires_at<=? AND choice IS NULL AND text_payload IS NOT NULL ORDER BY expires_at,owner_id,message_id LIMIT ?)',
        )
        .bind(now, take)
        .run();
      return result.meta.changes ?? 0;
    },
  };
}
