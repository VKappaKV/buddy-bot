export type DailyNoteDay = { ownerId: string; localDay: string; inputVersion: number; finalVersion: number };
export type DailyNoteSource = { messageId: string; sentAt: number; text: string };
export type FinalizedDailyNote = {
  ownerId: string;
  localDay: string;
  version: number;
  finalizedAt: number;
  sourceSnapshot: DailyNoteSource[];
  considerations: unknown;
  stale: boolean;
};

export type DailyNoteStore = {
  listEligibleClosedDays(
    ownerId: string,
    beforeDay: string,
    nowMs: number,
    limit: number,
  ): Promise<DailyNoteDay[]>;
  readSources(
    ownerId: string,
    localDay: string,
    limit: number,
  ): Promise<{ rows: DailyNoteSource[]; overflow: boolean }>;
  /** Run immediately after the source write in the same D1 batch, advancing only if that write changed a row. */
  dirtyStatement(ownerId: string, localDay: string): D1PreparedStatement | null;
  acquireLease(
    ownerId: string,
    localDay: string,
    version: number,
    token: string,
    now: number,
    leaseMs: number,
  ): Promise<boolean>;
  deferRetry(
    ownerId: string,
    localDay: string,
    version: number,
    token: string,
    now: number,
    retryAfter: number,
  ): Promise<boolean>;
  parkOverflow(
    ownerId: string,
    localDay: string,
    version: number,
    token: string,
    now: number,
  ): Promise<boolean>;
  finalize(input: {
    ownerId: string;
    localDay: string;
    version: number;
    token: string;
    now: number;
    finalizedAt: number;
    sourceSnapshot: DailyNoteSource[];
    considerations: unknown;
  }): Promise<boolean>;
  releaseLease(ownerId: string, localDay: string, token: string): Promise<void>;
  readLatest(ownerId: string, localDay: string): Promise<FinalizedDailyNote | null>;
};

const validDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [year, month, date] = day.split('-').map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && date >= 1 && date <= daysInMonth[month - 1];
};

const boundedLimit = (limit: number, max: number) =>
  Number.isInteger(limit) && limit > 0 ? Math.min(limit, max) : 0;

/** Durable, owner-scoped state and immutable revisions for generated daily notes. */
export function createDailyNoteStore(db: Pick<D1Database, 'prepare' | 'batch'>): DailyNoteStore {
  return {
    async listEligibleClosedDays(ownerId, beforeDay, nowMs, limit) {
      const take = boundedLimit(limit, 100);
      if (!ownerId || !validDay(beforeDay) || !Number.isSafeInteger(nowMs) || take === 0) return [];
      const result = await db
        .prepare(
          'SELECT owner_id, local_day, input_version, final_version FROM daily_note_days WHERE owner_id=? AND local_day<? AND input_version>final_version AND (overflow_version IS NULL OR overflow_version<>input_version) AND (retry_version IS NULL OR retry_version<>input_version OR retry_after IS NULL OR retry_after<=?) AND (lease_token IS NULL OR lease_expires_at<=?) ORDER BY local_day LIMIT ?',
        )
        .bind(ownerId, beforeDay, nowMs, nowMs, take)
        .all<{ owner_id: string; local_day: string; input_version: number; final_version: number }>();
      return (result.results ?? []).flatMap((row) =>
        validDay(row.local_day)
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
      if (!ownerId || !validDay(localDay) || take === 0) return { rows: [], overflow: false };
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
      if (!ownerId || !validDay(localDay)) return null;
      return db
        .prepare(
          'INSERT INTO daily_note_days (owner_id, local_day, input_version, final_version) SELECT ?, ?, 1, 0 WHERE changes()>0 ON CONFLICT(owner_id, local_day) DO UPDATE SET input_version=input_version+1, overflow_version=NULL, retry_version=NULL, retry_after=NULL, lease_token=NULL, lease_expires_at=NULL',
        )
        .bind(ownerId, localDay);
    },

    async acquireLease(ownerId, localDay, version, token, now, leaseMs) {
      if (
        !ownerId ||
        !validDay(localDay) ||
        !token ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(leaseMs) ||
        leaseMs < 1 ||
        !Number.isSafeInteger(now + leaseMs)
      )
        return false;
      const result = await db
        .prepare(
          'UPDATE daily_note_days SET lease_token=?, lease_expires_at=? WHERE owner_id=? AND local_day=? AND input_version=? AND input_version>final_version AND (overflow_version IS NULL OR overflow_version<>input_version) AND (retry_version IS NULL OR retry_version<>input_version OR retry_after IS NULL OR retry_after<=?) AND (lease_token IS NULL OR lease_expires_at<=?)',
        )
        .bind(token, now + leaseMs, ownerId, localDay, version, now, now)
        .run();
      return Boolean(result.meta.changes);
    },

    async deferRetry(ownerId, localDay, version, token, now, retryAfter) {
      if (
        !ownerId ||
        !validDay(localDay) ||
        !token ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(retryAfter) ||
        retryAfter <= now
      )
        return false;
      const result = await db
        .prepare(
          'UPDATE daily_note_days SET retry_version=input_version, retry_after=?, lease_token=NULL, lease_expires_at=NULL WHERE owner_id=? AND local_day=? AND input_version=? AND input_version>final_version AND lease_token=? AND lease_expires_at>?',
        )
        .bind(retryAfter, ownerId, localDay, version, token, now)
        .run();
      return Boolean(result.meta.changes);
    },

    async parkOverflow(ownerId, localDay, version, token, now) {
      if (
        !ownerId ||
        !validDay(localDay) ||
        !token ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        !Number.isSafeInteger(now)
      )
        return false;
      const result = await db
        .prepare(
          'UPDATE daily_note_days SET overflow_version=input_version, lease_token=NULL, lease_expires_at=NULL WHERE owner_id=? AND local_day=? AND input_version=? AND input_version>final_version AND lease_token=? AND lease_expires_at>?',
        )
        .bind(ownerId, localDay, version, token, now)
        .run();
      return Boolean(result.meta.changes);
    },

    async finalize(input) {
      const { ownerId, localDay, version, token, now, finalizedAt, sourceSnapshot, considerations } = input;
      if (
        !ownerId ||
        !validDay(localDay) ||
        !token ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(finalizedAt) ||
        !Array.isArray(sourceSnapshot) ||
        sourceSnapshot.length > 500
      )
        return false;
      const snapshotJson = JSON.stringify(sourceSnapshot);
      const considerationsJson = JSON.stringify(considerations);
      if (snapshotJson === undefined || considerationsJson === undefined) return false;
      const writes = await db.batch([
        db
          .prepare(
            'INSERT INTO daily_note_revisions (owner_id, local_day, input_version, finalized_at, source_snapshot_json, considerations_json) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM daily_note_days WHERE owner_id=? AND local_day=? AND input_version=? AND input_version>final_version AND lease_token=? AND lease_expires_at>?) ON CONFLICT(owner_id, local_day, input_version) DO NOTHING',
          )
          .bind(
            ownerId,
            localDay,
            version,
            finalizedAt,
            snapshotJson,
            considerationsJson,
            ownerId,
            localDay,
            version,
            token,
            now,
          ),
        db
          .prepare(
            'UPDATE daily_note_days SET final_version=?, retry_version=NULL, retry_after=NULL, lease_token=NULL, lease_expires_at=NULL WHERE owner_id=? AND local_day=? AND input_version=? AND input_version>final_version AND lease_token=? AND lease_expires_at>? AND EXISTS (SELECT 1 FROM daily_note_revisions WHERE owner_id=? AND local_day=? AND input_version=?)',
          )
          .bind(version, ownerId, localDay, version, token, now, ownerId, localDay, version),
      ]);
      return Boolean(writes[1]?.meta?.changes);
    },

    async releaseLease(ownerId, localDay, token) {
      if (!ownerId || !validDay(localDay) || !token) return;
      await db
        .prepare(
          'UPDATE daily_note_days SET lease_token=NULL, lease_expires_at=NULL WHERE owner_id=? AND local_day=? AND lease_token=?',
        )
        .bind(ownerId, localDay, token)
        .run();
    },

    async readLatest(ownerId, localDay) {
      if (!ownerId || !validDay(localDay)) return null;
      const row = await db
        .prepare(
          'SELECT r.input_version, r.finalized_at, r.source_snapshot_json, r.considerations_json, d.input_version AS current_version, d.final_version FROM daily_note_revisions r JOIN daily_note_days d ON d.owner_id=r.owner_id AND d.local_day=r.local_day WHERE r.owner_id=? AND r.local_day=? AND r.input_version<=d.final_version ORDER BY r.input_version DESC LIMIT 1',
        )
        .bind(ownerId, localDay)
        .first<{
          input_version: number;
          finalized_at: number;
          source_snapshot_json: string;
          considerations_json: string;
          current_version: number;
          final_version: number;
        }>();
      if (!row) return null;
      try {
        const sourceSnapshot = JSON.parse(row.source_snapshot_json) as DailyNoteSource[];
        const considerations = JSON.parse(row.considerations_json) as unknown;
        if (!Array.isArray(sourceSnapshot)) return null;
        return {
          ownerId,
          localDay,
          version: row.input_version,
          finalizedAt: row.finalized_at,
          sourceSnapshot,
          considerations,
          stale: row.current_version > row.final_version,
        };
      } catch {
        return null;
      }
    },
  };
}
