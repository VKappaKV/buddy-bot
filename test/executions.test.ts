import { expect, it, vi } from 'vitest';
import { expireExecutions, observeExecution, recentExecutions } from '../src/execution-log.ts';
import { executionLimit } from '../src/executions.ts';
import { applyD1Migrations, createD1TestDatabase } from './d1-fixture.ts';

it('keeps telemetry independent of delivery and bounds the indexed admin history', async () => {
  const { db, miniflare } = await createD1TestDatabase('execution-log');
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const run = () =>
      observeExecution(db, undefined, 'telegram', 'text', async (trace) => {
        trace.intent = 'save';
        return trace.measure('Decisione', (step) => {
          step.costUsd = 0;
          return 'private content';
        });
      });
    await expect(run()).resolves.toBe('private content');
    expect(warning).toHaveBeenCalledWith('Buddy execution telemetry unavailable');
    await applyD1Migrations(db, ['0026_executions.sql']);
    await run();
    const [entry] = await recentExecutions(db);
    expect(entry.steps[0].costUsd).toBe(0);
    expect(JSON.stringify(entry)).not.toContain('private content');
    await expect(
      observeExecution(db, undefined, 'whatsapp', 'text', async (trace) =>
        trace.measure('Risposta', () => {
          throw new Error('private failure');
        }),
      ),
    ).rejects.toThrow('private failure');
    const logged = await recentExecutions(db);
    expect(logged.find((item) => item.channel === 'whatsapp')).toMatchObject({
      status: 'error',
      steps: [{ name: 'Risposta', status: 'error' }],
    });
    expect(JSON.stringify(logged)).not.toContain('private failure');
    const insert = db.prepare('INSERT INTO executions (id, started_at, payload) VALUES (?, ?, ?)');
    const now = Date.now();
    await db.batch(
      Array.from({ length: executionLimit + 1 }, (_, index) => {
        const id = crypto.randomUUID();
        const startedAt = index === 0 ? 0 : now - index * 1000;
        return insert.bind(id, startedAt, JSON.stringify({ ...entry, id, startedAt }));
      }),
    );
    const recent = await recentExecutions(db);
    expect(recent).toHaveLength(executionLimit);
    expect(recent.at(-1)?.startedAt).toBe(now - (executionLimit - 2) * 1000);
    await expireExecutions(db);
    expect(await db.prepare('SELECT count(*) AS n FROM executions').first('n')).toBe(executionLimit + 2);
  } finally {
    warning.mockRestore();
    await miniflare.dispose();
  }
});

it('preserves delivery results and original failures when waitUntil throws synchronously', async () => {
  const { db, miniflare } = await createD1TestDatabase('execution-scheduling');
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const ctx = {
    waitUntil: () => {
      throw new Error('context unavailable');
    },
  } as unknown as ExecutionContext;
  try {
    await expect(
      observeExecution(db, ctx, 'telegram', 'text', async (trace) =>
        trace.measure('Risposta', () => 'delivered'),
      ),
    ).resolves.toBe('delivered');
    const failure = new Error('original delivery failure');
    await expect(
      observeExecution(db, ctx, 'telegram', 'text', async (trace) =>
        trace.measure('Risposta', () => {
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);
    expect(warning).toHaveBeenCalledTimes(2);
  } finally {
    warning.mockRestore();
    await miniflare.dispose();
  }
});

it('skips unreadable persisted payloads without hiding valid execution history', async () => {
  const { db, miniflare } = await createD1TestDatabase('execution-corruption');
  try {
    await applyD1Migrations(db, ['0026_executions.sql']);
    await observeExecution(db, undefined, 'telegram', 'text', async (trace) =>
      trace.measure('Decisione', () => 'done'),
    );
    for (const payload of ['[]', 'null', '{"id":"invalid"}']) {
      await db
        .prepare('INSERT INTO executions(id,started_at,payload) VALUES (?,?,?)')
        .bind(crypto.randomUUID(), Date.now(), payload)
        .run();
    }
    expect(await recentExecutions(db)).toHaveLength(1);
  } finally {
    await miniflare.dispose();
  }
});
