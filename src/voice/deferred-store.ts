import { decodeVoiceJob, type VoiceJob } from './job.ts';

type JobRow = {
  owner_id: string;
  message_id: string;
  job_json: string | null;
  lease_token: string | null;
  expires_at: number;
};

const validId = (value: string): boolean => value.length > 0 && value.length <= 256;
const validTime = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const pendingJob = "owner_id=? AND message_id=? AND status='pending' AND lease_token=?";
const activeLease = `${pendingJob} AND lease_until>? AND expires_at>?`;
const clearLease = 'lease_token=NULL,lease_until=NULL';

export function createVoiceDeferredStore(db: Pick<D1Database, 'prepare' | 'batch'>) {
  async function writeWithQuota(statement: D1PreparedStatement, ownerId: string, quotaUntil?: number) {
    const statements = [statement];
    if (quotaUntil !== undefined) {
      statements.push(
        db
          .prepare(`INSERT INTO voice_quota_waits(owner_id,quota_until)
        SELECT ?,? WHERE changes()>0 ON CONFLICT(owner_id) DO UPDATE SET quota_until=MAX(quota_until,excluded.quota_until)`)
          .bind(ownerId, quotaUntil),
      );
    }
    const [result] = await db.batch(statements);
    return (result?.meta?.changes ?? 0) > 0;
  }
  return {
    async alreadySaved(ownerId: string, messageId: string): Promise<boolean> {
      if (!validId(ownerId) || !validId(messageId)) return false;
      return Boolean(
        await db
          .prepare("SELECT 1 FROM diary WHERE channel='telegram' AND message_id=? AND owner=?")
          .bind(messageId, ownerId)
          .first(),
      );
    },
    async getQuotaUntil(ownerId: string, now: number): Promise<number | null> {
      if (!validId(ownerId) || !validTime(now)) return null;
      const row = await db
        .prepare('SELECT quota_until FROM voice_quota_waits WHERE owner_id=? AND quota_until>?')
        .bind(ownerId, now)
        .first<{ quota_until: number }>();
      return row?.quota_until ?? null;
    },

    async known(ownerId: string, messageId: string): Promise<boolean> {
      if (!validId(ownerId) || !validId(messageId)) return false;
      return !!(await db
        .prepare('SELECT 1 AS yes FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
        .bind(ownerId, messageId)
        .first());
    },

    async defer(
      job: VoiceJob,
      nextAttemptAt: number,
      expiresAt: number,
      now: number,
      quotaUntil?: number,
    ): Promise<void> {
      const decoded = decodeVoiceJob(job);
      if (
        !decoded ||
        !validTime(nextAttemptAt) ||
        !validTime(expiresAt) ||
        !validTime(now) ||
        expiresAt <= now ||
        nextAttemptAt > expiresAt ||
        (quotaUntil !== undefined && !validTime(quotaUntil))
      ) {
        throw new Error('Invalid deferred voice job');
      }
      const insert = db
        .prepare(`INSERT INTO voice_deferred_jobs
        (owner_id,message_id,job_json,status,next_attempt_at,expires_at,created_at)
        VALUES (?,?,?,'pending',?,?,?) ON CONFLICT(owner_id,message_id) DO NOTHING`)
        .bind(decoded.userId, decoded.messageId, JSON.stringify(decoded), nextAttemptAt, expiresAt, now);
      await writeWithQuota(insert, decoded.userId, quotaUntil);
    },

    async claimDue(
      ownerId: string,
      now: number,
      leaseToken: string,
      leaseMs: number,
    ): Promise<{ job: VoiceJob; token: string; expiresAt: number } | null> {
      if (
        !validId(ownerId) ||
        !validTime(now) ||
        !validId(leaseToken) ||
        !validTime(leaseMs) ||
        leaseMs < 1 ||
        !validTime(now + leaseMs)
      )
        return null;
      const row = await db
        .prepare(`UPDATE voice_deferred_jobs SET lease_token=?,lease_until=MIN(?,expires_at)
        WHERE owner_id=? AND message_id=(SELECT j.message_id FROM voice_deferred_jobs j
          WHERE j.owner_id=? AND j.status='pending' AND j.job_json IS NOT NULL AND j.expires_at>?
            AND j.next_attempt_at<=? AND COALESCE(
              (SELECT q.quota_until FROM voice_quota_waits q WHERE q.owner_id=j.owner_id),0
            )<=? AND (j.lease_until IS NULL OR j.lease_until<=?)
          ORDER BY j.next_attempt_at,j.created_at,j.message_id LIMIT 1)
          AND status='pending' AND expires_at>? AND (lease_until IS NULL OR lease_until<=?)
        RETURNING owner_id,message_id,job_json,lease_token,expires_at`)
        .bind(leaseToken, now + leaseMs, ownerId, ownerId, now, now, now, now, now, now)
        .first<JobRow>();
      let job: VoiceJob | undefined;
      try {
        job = row?.job_json ? decodeVoiceJob(JSON.parse(row.job_json) as unknown) : undefined;
      } catch {
        job = undefined;
      }
      if (
        row &&
        row.lease_token &&
        (!job || job.userId !== row.owner_id || job.userId !== ownerId || job.messageId !== row.message_id)
      ) {
        await db
          .prepare(`UPDATE voice_deferred_jobs SET status='expired',job_json=NULL,${clearLease}
          WHERE ${pendingJob}`)
          .bind(row.owner_id, row.message_id, row.lease_token)
          .run();
        return null;
      }
      return job && row?.lease_token ? { job, token: row.lease_token, expiresAt: row.expires_at } : null;
    },

    async finish(ownerId: string, messageId: string, leaseToken: string, now: number): Promise<boolean> {
      if (!validId(ownerId) || !validId(messageId) || !validId(leaseToken) || !validTime(now)) return false;
      const result = await db
        .prepare(
          `UPDATE voice_deferred_jobs SET status='done',job_json=NULL,${clearLease} WHERE ${activeLease}`,
        )
        .bind(ownerId, messageId, leaseToken, now, now)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },

    async retry(
      ownerId: string,
      messageId: string,
      leaseToken: string,
      now: number,
      nextAttemptAt: number,
      quotaUntil?: number,
    ): Promise<boolean> {
      if (
        !validId(ownerId) ||
        !validId(messageId) ||
        !validId(leaseToken) ||
        !validTime(now) ||
        !validTime(nextAttemptAt) ||
        (quotaUntil !== undefined && !validTime(quotaUntil))
      )
        return false;
      const update = db
        .prepare(`UPDATE voice_deferred_jobs SET next_attempt_at=?,${clearLease} WHERE ${activeLease}`)
        .bind(nextAttemptAt, ownerId, messageId, leaseToken, now, now);
      return writeWithQuota(update, ownerId, quotaUntil);
    },

    async expire(ownerId: string | null, now: number): Promise<void> {
      if ((ownerId !== null && !validId(ownerId)) || !validTime(now)) return;
      await db
        .prepare(`UPDATE voice_deferred_jobs SET status='expired',job_json=NULL,${clearLease}
        WHERE (owner_id,message_id) IN (SELECT owner_id,message_id FROM voice_deferred_jobs
          WHERE (? IS NULL OR owner_id=?) AND status='pending' AND expires_at<=?
            AND (lease_until IS NULL OR lease_until<=?)
          ORDER BY expires_at,owner_id,message_id LIMIT 50)`)
        .bind(ownerId, ownerId, now, now)
        .run();
    },

    async counts(ownerId: string): Promise<{ pending: number; expired: number }> {
      if (!validId(ownerId)) return { pending: 0, expired: 0 };
      const row = await db
        .prepare(`SELECT SUM(status='pending') AS pending,SUM(status='expired') AS expired
        FROM voice_deferred_jobs WHERE owner_id=?`)
        .bind(ownerId)
        .first<{ pending: number | null; expired: number | null }>();
      return { pending: row?.pending ?? 0, expired: row?.expired ?? 0 };
    },
  };
}
