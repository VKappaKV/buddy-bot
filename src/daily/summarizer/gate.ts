export interface DailySummarizerGate {
  claim(token: string, now: number, holdUntil: number): Promise<boolean>;
  pause(token: string, now: number, until: number): Promise<boolean>;
  release(token: string): Promise<void>;
}

function validateToken(token: string): void {
  if (typeof token !== 'string' || token.length === 0) throw new RangeError('token must be nonempty');
}

function validateTime(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`${name} must be a nonnegative safe integer`);
}

function validateFuture(now: number, until: number, name: string): void {
  validateTime(now, 'now');
  validateTime(until, name);
  if (until <= now) throw new RangeError(`${name} must be in the future`);
}

export function createDailySummarizerGate(db: Pick<D1Database, 'prepare'>): DailySummarizerGate {
  return {
    async claim(token, now, holdUntil) {
      validateToken(token);
      validateFuture(now, holdUntil, 'holdUntil');
      const result = await db
        .prepare(
          `INSERT INTO daily_summarizer_gate(singleton, deadline, lease_token)
           VALUES (1, ?, ?)
           ON CONFLICT(singleton) DO UPDATE SET deadline=excluded.deadline, lease_token=excluded.lease_token
           WHERE daily_summarizer_gate.deadline <= ?`,
        )
        .bind(holdUntil, token, now)
        .run();
      return result.meta.changes === 1;
    },
    async pause(token, now, until) {
      validateToken(token);
      validateFuture(now, until, 'until');
      const result = await db
        .prepare(
          `UPDATE daily_summarizer_gate
           SET deadline=MAX(deadline, ?), lease_token=NULL
           WHERE singleton=1 AND lease_token=? AND deadline > ?`,
        )
        .bind(until, token, now)
        .run();
      return result.meta.changes === 1;
    },
    async release(token) {
      validateToken(token);
      await db
        .prepare(
          'UPDATE daily_summarizer_gate SET deadline=0, lease_token=NULL WHERE singleton=1 AND lease_token=?',
        )
        .bind(token)
        .run();
    },
  };
}
