import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDailySummarizerGate } from '../src/daily-summarizer-gate.ts';

describe('daily summarizer gate with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let gate: ReturnType<typeof createDailySummarizerGate>;

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'daily-summarizer-gate' },
    });
    db = await mf.getD1Database('DB');
    const migration = await readFile(
      new URL('../migrations/0018_daily_summarizer_gate.sql', import.meta.url),
      'utf8',
    );
    for (const statement of migration
      .split(';')
      .map((sql) => sql.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
    gate = createDailySummarizerGate(db);
  });

  afterEach(async () => mf.dispose());

  it('grants one concurrent claim and reclaims exactly at the deadline', async () => {
    const claims = await Promise.all([gate.claim('a', 100, 200), gate.claim('b', 100, 200)]);
    expect(claims.sort()).toEqual([false, true]);
    expect(await gate.claim('c', 199, 300)).toBe(false);
    expect(await gate.claim('c', 200, 300)).toBe(true);
  });

  it('pauses only the live token and preserves the longest pause across callers', async () => {
    expect(await gate.claim('a', 10, 20)).toBe(true);
    expect(await gate.pause('a', 15, 100)).toBe(true);
    expect(await gate.claim('b', 99, 120)).toBe(false);
    expect(await gate.claim('b', 100, 120)).toBe(true);
    expect(await gate.pause('a', 100, 1_000)).toBe(false);
  });

  it('makes stale releases inert after a later claim or pause', async () => {
    expect(await gate.claim('old', 1, 2)).toBe(true);
    expect(await gate.claim('new', 2, 20)).toBe(true);
    await gate.release('old');
    expect(await gate.claim('third', 3, 30)).toBe(false);
    expect(await gate.pause('new', 3, 50)).toBe(true);
    await gate.release('new');
    expect(await gate.claim('third', 49, 60)).toBe(false);
    expect(await gate.claim('third', 50, 60)).toBe(true);
  });

  it('keeps an unknown outcome fenced until lease expiry or a persisted pause', async () => {
    expect(await gate.claim('uncertain', 1_000, 2_000)).toBe(true);
    const otherCaller = createDailySummarizerGate(db);
    expect(await otherCaller.claim('retry', 1_999, 3_000)).toBe(false);
    expect(await otherCaller.claim('retry', 2_000, 3_000)).toBe(true);
    expect(await otherCaller.pause('retry', 2_001, 5_000)).toBe(true);
    expect(await gate.claim('later', 4_999, 6_000)).toBe(false);
    expect(await gate.claim('later', 5_000, 6_000)).toBe(true);
  });
});
