import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPeriodReportStore } from '../src/period-report-store.ts';

describe('period report store with D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createPeriodReportStore>;
  const ownerId = 'period-owner';
  const range = { cadence: 'week' as const, startDay: '2026-11-23', endDayExclusive: '2026-11-30' };

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'period-reports' },
    });
    db = await mf.getD1Database('DB');
    for (const migrationName of [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0009_period_reports.sql',
    ]) {
      const migration = await readFile(new URL(`../migrations/${migrationName}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    store = createPeriodReportStore(db);
    await db
      .prepare(
        'INSERT INTO daily_note_days (owner_id,local_day,input_version,final_version) VALUES (?,?,1,1)',
      )
      .bind(ownerId, '2026-11-25')
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,1,10,?,?)',
      )
      .bind(ownerId, '2026-11-25', '[{"messageId":"m1"}]', '{"summary":"Done"}')
      .run();
  });

  afterEach(async () => {
    await mf.dispose();
  });

  it('reads current notes, commits immutable report, and marks it stale after a late revision', async () => {
    const sources = await store.readSources(ownerId, range);
    expect(sources.status).toBe('ready');
    expect(sources.days).toHaveLength(1);
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: sources.sourceKey!,
        generatedAt: 20,
        body: { summary: 'Week' },
        references: sources.days,
      }),
    ).toBe(true);
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: sources.sourceKey!,
        generatedAt: 21,
        body: { summary: 'Duplicate' },
        references: [],
      }),
    ).toBe(false);
    expect(await store.readLatest(ownerId, range)).toMatchObject({
      stale: false,
      body: { summary: 'Week' },
      references: sources.days,
    });

    await db
      .prepare('UPDATE daily_note_days SET input_version=2 WHERE owner_id=? AND local_day=?')
      .bind(ownerId, '2026-11-25')
      .run();
    expect(await store.readSources(ownerId, range)).toMatchObject({ status: 'blocked', sourceKey: null });
    expect(await store.readLatest(ownerId, range)).toMatchObject({ stale: true });
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: sources.sourceKey!,
        generatedAt: 22,
        body: {},
        references: [],
      }),
    ).toBe(false);
  });

  it('isolates owners and rejects invalid or overlong ranges', async () => {
    expect((await store.readSources('other-owner', range)).status).toBe('empty');
    expect((await store.readSources(ownerId, { ...range, endDayExclusive: '2026-12-25' })).status).toBe(
      'empty',
    );
    expect(
      await store.write({ ownerId, range, sourceKey: '[]', generatedAt: 1, body: {}, references: [] }),
    ).toBe(false);
  });

  it('prefers the current clean source over a later generated historical report', async () => {
    const v9 = await store.readSources(ownerId, range);
    expect(v9.status).toBe('ready');
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: v9.sourceKey!,
        generatedAt: 50,
        body: { summary: 'v9' },
        references: [],
      }),
    ).toBe(true);

    await db
      .prepare('UPDATE daily_note_days SET input_version=2,final_version=2 WHERE owner_id=? AND local_day=?')
      .bind(ownerId, '2026-11-25')
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,2,11,?,?)',
      )
      .bind(ownerId, '2026-11-25', '[{"messageId":"m2"}]', '{"summary":"v10"}')
      .run();
    const v10 = await store.readSources(ownerId, range);
    expect(v10.status).toBe('ready');
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: v10.sourceKey!,
        generatedAt: 50,
        body: { summary: 'v10' },
        references: [],
      }),
    ).toBe(true);

    expect(await store.readLatest(ownerId, range)).toMatchObject({
      sourceKey: v10.sourceKey,
      stale: false,
      body: { summary: 'v10' },
    });

    await db
      .prepare('UPDATE daily_note_days SET input_version=3,final_version=3 WHERE owner_id=? AND local_day=?')
      .bind(ownerId, '2026-11-25')
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,3,12,?,?)',
      )
      .bind(ownerId, '2026-11-25', '[{"messageId":"m3"}]', '{"summary":"v11"}')
      .run();
    expect(await store.readLatest(ownerId, range)).toMatchObject({
      sourceKey: v10.sourceKey,
      stale: true,
      body: { summary: 'v10' },
    });
  });
});
