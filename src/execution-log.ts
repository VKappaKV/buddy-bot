import { Option } from 'effect';
import { dayMs } from './calendar.ts';
import {
  decodeExecution,
  decodeStoredExecution,
  executionLimit,
  type Execution,
  type ExecutionStep,
} from './executions.ts';

const retentionMs = 7 * dayMs;

export async function recentExecutions(db: D1Database) {
  const rows = await db
    .prepare('SELECT payload FROM executions WHERE started_at >= ? ORDER BY started_at DESC, id DESC LIMIT ?')
    .bind(Date.now() - retentionMs, executionLimit)
    .all<{ payload: string }>();
  return rows.results.flatMap(({ payload }) => {
    const entry = decodeStoredExecution(payload);
    return Option.isSome(entry) ? [entry.value] : [];
  });
}

export async function expireExecutions(db: D1Database) {
  await db
    .prepare(
      'DELETE FROM executions WHERE id IN (SELECT id FROM executions WHERE started_at < ? ORDER BY started_at, id LIMIT 500)',
    )
    .bind(Date.now() - retentionMs)
    .run();
}

type Step = { -readonly [Key in keyof ExecutionStep]: ExecutionStep[Key] };

export class ExecutionTrace {
  readonly id = crypto.randomUUID();
  readonly startedAt = Date.now();
  readonly steps: Step[] = [];
  intent?: Execution['intent'];
  status: Execution['status'] = 'ok';

  async measure<T>(name: Step['name'], work: (step: Step) => T | Promise<T>): Promise<T> {
    const start = Date.now();
    const step: Step = { name, durationMs: 0, status: 'ok' };
    this.steps.push(step);
    try {
      return await work(step);
    } catch (error) {
      step.status = 'error';
      // Capture can intentionally absorb an uncertain delivery to avoid a duplicate reply.
      if (name === 'Risposta' || name === 'Download') this.status = 'error';
      throw error;
    } finally {
      step.durationMs = Math.max(0, Date.now() - start);
    }
  }
}

async function record(
  db: D1Database,
  trace: ExecutionTrace,
  channel: Execution['channel'],
  input: Execution['input'],
  parentId?: string,
) {
  const { id, startedAt, status, steps, intent } = trace;
  const entry = decodeExecution({
    id,
    startedAt,
    channel,
    input,
    status,
    steps,
    durationMs: Math.max(0, Date.now() - startedAt),
    ...(intent && { intent }),
    ...(parentId && { parentId }),
  });
  await db
    .prepare('INSERT INTO executions (id, started_at, payload) VALUES (?, ?, ?)')
    .bind(id, startedAt, JSON.stringify(entry))
    .run();
}

// Ignore empty attempts (unauthorized messages and duplicate deliveries).
// A telemetry failure must never turn a delivered message into a retry.
export async function observeExecution<T>(
  db: D1Database,
  ctx: ExecutionContext | undefined,
  channel: Execution['channel'],
  input: Execution['input'],
  work: (trace: ExecutionTrace) => Promise<T>,
  parentId?: string,
): Promise<T> {
  const trace = new ExecutionTrace();
  try {
    return await work(trace);
  } catch (error) {
    trace.status = 'error';
    throw error;
  } finally {
    if (trace.steps.length || trace.status === 'error') {
      const task = record(db, trace, channel, input, parentId).catch(() => {
        console.warn('Buddy execution telemetry unavailable');
      });
      if (ctx) {
        try {
          ctx.waitUntil(task);
        } catch {
          // Scheduling telemetry must not replace the work result or its original failure.
          await task;
        }
      } else await task;
    }
  }
}
