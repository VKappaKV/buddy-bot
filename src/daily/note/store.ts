import { Option, Schema } from 'effect';
import { isCalendarDay } from '../../calendar.ts';
import { DailyNoteFactSchema, type DailyNoteFact } from '../../diary/facts.ts';

export type DailyNoteDay = { ownerId: string; localDay: string; inputVersion: number; finalVersion: number };
const timestamp = Schema.Int.check(Schema.isBetween({ minimum: -8.64e15, maximum: 8.64e15 }));
const source = Schema.Struct({
  messageId: Schema.NonEmptyString,
  sentAt: timestamp,
  text: Schema.String,
});
export type DailyNoteSource = typeof source.Type;

const storedConsiderations = Schema.Union([
  Schema.Struct({ text: Schema.String, summary: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ summary: Schema.String, text: Schema.optionalKey(Schema.Never) }),
]);
const revisionPayload = Schema.Struct({
  sourceSnapshot: Schema.Array(source).check(Schema.isMaxLength(500)),
  considerations: storedConsiderations,
  facts: Schema.Array(DailyNoteFactSchema).check(Schema.isMaxLength(100)),
});

type RevisionPayload = typeof revisionPayload.Type;

export type FinalizedDailyNote = RevisionPayload & {
  ownerId: string;
  localDay: string;
  version: number;
  finalizedAt: number;
  stale: boolean;
};

type DailyRevisionInput = Omit<RevisionPayload, 'facts'> & {
  ownerId: string;
  localDay: string;
  version: number;
  token: string;
  now: number;
  finalizedAt: number;
  facts?: readonly DailyNoteFact[];
};

type DayLease = [ownerId: string, localDay: string, version: number, token: string, now: number];
const pendingDay = 'owner_id=? AND local_day=? AND input_version=? AND input_version>final_version';
const heldLease = `${pendingDay} AND lease_token=? AND lease_expires_at>?`;
const clearLease = 'lease_token=NULL, lease_expires_at=NULL';
const hasDraft =
  'EXISTS (SELECT 1 FROM daily_note_revisions r WHERE r.owner_id=daily_note_days.owner_id AND r.local_day=daily_note_days.local_day AND r.input_version=daily_note_days.input_version)';

function validLease([ownerId, localDay, version, token, now]: DayLease): boolean {
  return Boolean(
    ownerId &&
    isCalendarDay(localDay) &&
    token &&
    Number.isSafeInteger(version) &&
    version > 0 &&
    Number.isSafeInteger(now),
  );
}

export type DailyNoteStore = {
  listEligibleClosedDays(
    ownerId: string,
    beforeDay: string,
    nowMs: number,
    limit: number,
    preparedOnly?: boolean,
  ): Promise<DailyNoteDay[]>;
  readSources(
    ownerId: string,
    localDay: string,
    limit: number,
  ): Promise<{ rows: DailyNoteSource[]; overflow: boolean }>;
  /** Run immediately after the source write in the same D1 batch, advancing only if that write changed a row. */
  dirtyStatement(ownerId: string, localDay: string): D1PreparedStatement | null;
  acquireLease(...args: [...DayLease, leaseMs: number]): Promise<boolean>;
  deferRetry(...args: [...DayLease, retryAfter: number]): Promise<boolean>;
  parkOverflow(...lease: DayLease): Promise<boolean>;
  finalize(input: DailyRevisionInput): Promise<boolean>;
  /** Persist a validated draft under the current lease without publishing it. */
  prepareRevision(input: DailyRevisionInput): Promise<boolean>;
  /** A corrupt current revision cannot be published as though it were absent. */
  readRevision(ownerId: string, localDay: string, version: number): Promise<FinalizedDailyNote | null>;
  releaseLease(ownerId: string, localDay: string, token: string): Promise<void>;
  readLatest(ownerId: string, localDay: string): Promise<FinalizedDailyNote | null>;
};

const boundedLimit = (limit: number, max: number) =>
  Number.isInteger(limit) && limit > 0 ? Math.min(limit, max) : 0;

const decodeRevisionRow = Schema.decodeUnknownOption(
  Schema.Struct({
    input_version: Schema.Int.check(Schema.isGreaterThan(0)),
    finalized_at: timestamp,
    source_snapshot_json: Schema.fromJsonString(revisionPayload.fields.sourceSnapshot),
    considerations_json: Schema.fromJsonString(revisionPayload.fields.considerations),
    facts_json: Schema.fromJsonString(revisionPayload.fields.facts),
    current_version: Schema.Int.check(Schema.isGreaterThan(0)),
    final_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }).check(
    Schema.makeFilter(
      (row) => row.final_version <= row.current_version && row.input_version <= row.current_version,
    ),
  ),
);
const isRevisionPayload = Schema.is(revisionPayload);
const isTimestamp = Schema.is(timestamp);

function decodeRevision(row: unknown, ownerId: string, localDay: string): FinalizedDailyNote | null {
  const parsed = decodeRevisionRow(row);
  if (Option.isNone(parsed)) return null;
  const data = parsed.value;
  return {
    ownerId,
    localDay,
    version: data.input_version,
    finalizedAt: data.finalized_at,
    sourceSnapshot: data.source_snapshot_json,
    considerations: data.considerations_json,
    facts: data.facts_json,
    stale: data.current_version > data.final_version,
  };
}

export class InvalidDailyNoteRevision extends Error {}

const selectRevision =
  'SELECT r.input_version, r.finalized_at, r.source_snapshot_json, r.considerations_json, r.facts_json, d.input_version AS current_version, d.final_version FROM daily_note_revisions r JOIN daily_note_days d ON d.owner_id=r.owner_id AND d.local_day=r.local_day WHERE r.owner_id=? AND r.local_day=?';

function revisionInsert(db: Pick<D1Database, 'prepare'>, input: DailyRevisionInput) {
  const {
    ownerId,
    localDay,
    version,
    token,
    now,
    finalizedAt,
    sourceSnapshot,
    considerations,
    facts = [],
  } = input;
  const lease: DayLease = [ownerId, localDay, version, token, now];
  if (
    !validLease(lease) ||
    !isTimestamp(finalizedAt) ||
    !isRevisionPayload({ sourceSnapshot, considerations, facts })
  )
    return null;
  const snapshotJson = JSON.stringify(sourceSnapshot);
  const considerationsJson = JSON.stringify(considerations);
  const factsJson = JSON.stringify(facts);
  if (snapshotJson === undefined || considerationsJson === undefined || factsJson === undefined) return null;
  return db
    .prepare(
      `INSERT INTO daily_note_revisions (owner_id, local_day, input_version, finalized_at, source_snapshot_json, considerations_json, facts_json) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM daily_note_days WHERE ${heldLease}) ON CONFLICT(owner_id, local_day, input_version) DO NOTHING`,
    )
    .bind(ownerId, localDay, version, finalizedAt, snapshotJson, considerationsJson, factsJson, ...lease);
}

/** Durable, owner-scoped state and immutable revisions for generated daily notes. */
export function createDailyNoteStore(db: Pick<D1Database, 'prepare' | 'batch'>): DailyNoteStore {
  const releaseWith = async (changes: string, lease: DayLease, ...values: number[]) => {
    if (!validLease(lease)) return false;
    const result = await db
      .prepare(`UPDATE daily_note_days SET ${changes}, ${clearLease} WHERE ${heldLease}`)
      .bind(...values, ...lease)
      .run();
    return Boolean(result.meta.changes);
  };
  return {
    async listEligibleClosedDays(ownerId, beforeDay, nowMs, limit, preparedOnly = false) {
      const take = boundedLimit(limit, 100);
      if (!ownerId || !isCalendarDay(beforeDay) || !Number.isSafeInteger(nowMs) || take === 0) return [];
      const preparedOnlyClause = preparedOnly ? ` AND ${hasDraft}` : '';
      const result = await db
        .prepare(
          `SELECT owner_id, local_day, input_version, final_version FROM daily_note_days WHERE owner_id=? AND local_day<? AND input_version>final_version AND (overflow_version IS NULL OR overflow_version<>input_version) AND (retry_version IS NULL OR retry_version<>input_version OR retry_after IS NULL OR retry_after<=?) AND (lease_token IS NULL OR lease_expires_at<=?)${preparedOnlyClause} ORDER BY ${hasDraft} DESC, local_day LIMIT ?`,
        )
        .bind(ownerId, beforeDay, nowMs, nowMs, take)
        .all<{ owner_id: string; local_day: string; input_version: number; final_version: number }>();
      return (result.results ?? []).flatMap((row) =>
        isCalendarDay(row.local_day)
          ? [
              {
                ownerId: row.owner_id,
                localDay: row.local_day,
                inputVersion: row.input_version,
                finalVersion: row.final_version,
              },
            ]
          : [],
      );
    },

    async readSources(ownerId, localDay, limit) {
      const take = boundedLimit(limit, 500);
      if (!ownerId || !isCalendarDay(localDay) || take === 0) return { rows: [], overflow: false };
      const result = await db
        .prepare(
          "SELECT message_id, sent_at, text FROM diary WHERE channel='telegram' AND owner=? AND local_day=? AND sent_at IS NOT NULL ORDER BY sent_at, message_id LIMIT ?",
        )
        .bind(ownerId, localDay, take + 1)
        .all<{ message_id: string; sent_at: number; text: string }>();
      const rows = result.results ?? [];
      return {
        rows: rows
          .slice(0, take)
          .map(({ message_id, sent_at, text }) => ({ messageId: message_id, sentAt: sent_at, text })),
        overflow: rows.length > take,
      };
    },

    dirtyStatement(ownerId, localDay) {
      if (!ownerId || !isCalendarDay(localDay)) return null;
      return db
        .prepare(
          'INSERT INTO daily_note_days (owner_id, local_day, input_version, final_version) SELECT ?, ?, 1, 0 WHERE changes()>0 ON CONFLICT(owner_id, local_day) DO UPDATE SET input_version=input_version+1, overflow_version=NULL, retry_version=NULL, retry_after=NULL, lease_token=NULL, lease_expires_at=NULL',
        )
        .bind(ownerId, localDay);
    },

    async acquireLease(ownerId, localDay, version, token, now, leaseMs) {
      if (
        !validLease([ownerId, localDay, version, token, now]) ||
        !Number.isSafeInteger(leaseMs) ||
        leaseMs < 1 ||
        !Number.isSafeInteger(now + leaseMs)
      )
        return false;
      const result = await db
        .prepare(
          `UPDATE daily_note_days SET lease_token=?, lease_expires_at=? WHERE ${pendingDay} AND (overflow_version IS NULL OR overflow_version<>input_version) AND (retry_version IS NULL OR retry_version<>input_version OR retry_after IS NULL OR retry_after<=?) AND (lease_token IS NULL OR lease_expires_at<=?)`,
        )
        .bind(token, now + leaseMs, ownerId, localDay, version, now, now)
        .run();
      return Boolean(result.meta.changes);
    },

    async deferRetry(ownerId, localDay, version, token, now, retryAfter) {
      if (!Number.isSafeInteger(retryAfter) || retryAfter <= now) return false;
      return releaseWith(
        'retry_version=input_version, retry_after=?',
        [ownerId, localDay, version, token, now],
        retryAfter,
      );
    },

    parkOverflow(...lease) {
      return releaseWith('overflow_version=input_version', lease);
    },

    async finalize(input) {
      const { ownerId, localDay, version, token, now } = input;
      const insert = revisionInsert(db, input);
      if (!insert) return false;
      const writes = await db.batch([
        insert,
        db
          .prepare(
            `UPDATE daily_note_days SET final_version=?, retry_version=NULL, retry_after=NULL, ${clearLease} WHERE ${heldLease} AND ${hasDraft}`,
          )
          .bind(version, ownerId, localDay, version, token, now),
      ]);
      return Boolean(writes[1]?.meta?.changes);
    },

    async prepareRevision(input) {
      const { ownerId, localDay, version } = input;
      const insert = revisionInsert(db, input);
      if (!insert) return false;
      const result = await insert.run();
      if (result.meta.changes) return true;
      const existing = await db
        .prepare(
          'SELECT 1 FROM daily_note_revisions r JOIN daily_note_days d ON d.owner_id=r.owner_id AND d.local_day=r.local_day WHERE r.owner_id=? AND r.local_day=? AND r.input_version=? AND d.input_version=? AND d.input_version>d.final_version AND d.lease_token=? AND d.lease_expires_at>?',
        )
        .bind(ownerId, localDay, version, version, input.token, input.now)
        .first();
      return Boolean(existing);
    },

    async readRevision(ownerId, localDay, version) {
      if (!ownerId || !isCalendarDay(localDay) || !Number.isSafeInteger(version) || version < 1) return null;
      const row = await db
        .prepare(`${selectRevision} AND r.input_version=? AND d.input_version=?`)
        .bind(ownerId, localDay, version, version)
        .first<unknown>();
      if (row === null) return null;
      const note = decodeRevision(row, ownerId, localDay);
      if (!note) throw new InvalidDailyNoteRevision('Stored daily-note revision is invalid');
      return note;
    },

    async releaseLease(ownerId, localDay, token) {
      if (!ownerId || !isCalendarDay(localDay) || !token) return;
      await db
        .prepare(
          `UPDATE daily_note_days SET ${clearLease} WHERE owner_id=? AND local_day=? AND lease_token=?`,
        )
        .bind(ownerId, localDay, token)
        .run();
    },

    async readLatest(ownerId, localDay) {
      if (!ownerId || !isCalendarDay(localDay)) return null;
      const row = await db
        .prepare(
          `${selectRevision} AND r.input_version<=d.final_version ORDER BY r.input_version DESC LIMIT 1`,
        )
        .bind(ownerId, localDay)
        .first<unknown>();
      return row ? decodeRevision(row, ownerId, localDay) : null;
    },
  };
}
