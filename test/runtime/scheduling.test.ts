import { expect, it, vi } from 'vitest';
import { handleScheduled } from '../../src/runtime/scheduling.ts';
import type { Env } from '../../src/runtime/env.ts';

it('continues owner cleanup if the host rejects telemetry scheduling', async () => {
  const statements: string[] = [];
  const statement = {
    bind() {
      return this;
    },
    async first() {
      return null;
    },
    async run() {
      return { meta: { changes: 0 } };
    },
  };
  const env = {
    DB: {
      prepare(sql: string) {
        statements.push(sql);
        return statement;
      },
    },
  } as unknown as Env;
  const waitUntil = vi.fn(() => {
    throw new Error('Execution context closed');
  });
  await expect(
    handleScheduled({ scheduledTime: Date.now() } as ScheduledController, env, {
      waitUntil,
    } as unknown as ExecutionContext),
  ).resolves.toBeUndefined();
  expect(waitUntil).toHaveBeenCalledOnce();
  expect(statements.some((sql) => sql.startsWith('DELETE FROM executions'))).toBe(true);
  expect(statements.some((sql) => sql.startsWith('UPDATE diary_intents'))).toBe(true);
});
