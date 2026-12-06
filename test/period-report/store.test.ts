import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPeriodReportStore } from '../../src/period-report/store.ts';
import { aggregatePeriodFacts, refreshPeriodReport } from '../../src/period-report/command.ts';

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
      '0020_daily_note_facts.sql',
    ]) {
      const migration = await readFile(new URL(`../../migrations/${migrationName}`, import.meta.url), 'utf8');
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
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json,facts_json) VALUES (?,?,1,10,?,?,?)',
      )
      .bind(
        ownerId,
        '2026-11-25',
        '[{"messageId":"m1"}]',
        '{"text":"Done"}',
        '[{"type":"progress","area":"work","description":"Shipped v1","sourceNoteId":"m1"}]',
      )
      .run();
  });

  afterEach(async () => {
    await mf.dispose();
  });

  it('serves a current report in one database call and rejects a malformed source revision', async () => {
    const sources = await store.readSources(ownerId, range);
    expect(
      await store.write({
        ownerId,
        range,
        sourceKey: sources.sourceKey!,
        generatedAt: 20,
        body: { text: 'Week' },
        references: [],
      }),
    ).toBe(true);

    const prepare = vi.fn(db.prepare.bind(db));
    const input = {
      store: createPeriodReportStore({ prepare, batch: db.batch.bind(db) }),
      ownerId,
      range,
      today: range.endDayExclusive,
    };
    expect(await refreshPeriodReport(input)).toMatchObject({ status: 'current' });
    expect(prepare).toHaveBeenCalledTimes(1);

    for (const invalidFacts of [
      '[',
      '{}',
      '[null]',
      '[{"type":"progress","description":"Sample","sourceNoteId":"m1","area":1}]',
    ]) {
      await db
        .prepare('UPDATE daily_note_revisions SET facts_json=? WHERE owner_id=? AND local_day=?')
        .bind(invalidFacts, ownerId, '2026-11-25')
        .run();
      expect(await store.readSources(ownerId, range)).toMatchObject({ status: 'blocked' });
      expect(await refreshPeriodReport(input)).toMatchObject({
        status: 'pending',
        reason: 'blocked',
        report: { stale: true, body: { text: 'Week' } },
      });
    }
  });

  it('reads current notes, commits immutable report, and marks it stale after a late revision', async () => {
    const sources = await store.readSources(ownerId, range);
    expect(sources.status).toBe('ready');
    expect(sources.days).toHaveLength(1);
    expect(sources.days[0]?.facts).toEqual([
      { type: 'progress', area: 'work', description: 'Shipped v1', sourceNoteId: 'm1' },
    ]);
    expect(sources.sourceKey).toMatch(/^facts-v1:/u);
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

  it('rebuilds the source key after corrections and preserves facts provenance', async () => {
    const old = await store.readSources(ownerId, range);
    await store.write({
      ownerId,
      range,
      sourceKey: old.sourceKey!,
      generatedAt: 10,
      body: {},
      references: [],
    });
    await db
      .prepare('UPDATE daily_note_days SET input_version=2,final_version=2 WHERE owner_id=? AND local_day=?')
      .bind(ownerId, '2026-11-25')
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json,facts_json) VALUES (?,?,2,11,?,?,?)',
      )
      .bind(
        ownerId,
        '2026-11-25',
        '[{"messageId":"m2"}]',
        '{"summary":"Corrected"}',
        '[{"type":"commitment","area":"work","description":"Review draft","sourceNoteId":"m2"}]',
      )
      .run();
    const revised = await store.readSources(ownerId, range);
    expect(revised.sourceKey).not.toBe(old.sourceKey);
    expect(revised.days[0]?.facts[0]).toMatchObject({ type: 'commitment', sourceNoteId: 'm2' });
    expect(await store.readLatest(ownerId, range)).toMatchObject({ stale: true });
  });

  it('bounds monthly reads and keeps pre-facts revisions readable with empty facts', async () => {
    const month = { cadence: 'month' as const, startDay: '2026-11-01', endDayExclusive: '2026-12-01' };
    const sources = await store.readSources(ownerId, month);
    expect(sources.status).toBe('ready');
    expect(sources.days[0]?.facts).toHaveLength(1);
    await db
      .prepare(
        "UPDATE daily_note_revisions SET facts_json='[]' WHERE owner_id=? AND local_day=? AND input_version=1",
      )
      .bind(ownerId, '2026-11-25')
      .run();
    expect((await store.readSources(ownerId, month)).days[0]?.facts).toEqual([]);
    await db
      .prepare(
        'INSERT INTO period_report_revisions (owner_id,cadence,start_day,end_day_exclusive,source_key,generated_at,body_json,references_json) VALUES (?,?,?,?,?,?,?,?)',
      )
      .bind(
        ownerId,
        'month',
        month.startDay,
        month.endDayExclusive,
        JSON.stringify([['2026-11-25', 1]]),
        1,
        '{"text":"legacy"}',
        '[]',
      )
      .run();
    expect(await store.readLatest(ownerId, month)).toMatchObject({ stale: true, body: { text: 'legacy' } });
  });

  it('aggregates themes and statistics across days with source attribution', () => {
    const result = aggregatePeriodFacts([
      {
        localDay: '2026-11-25',
        facts: [{ type: 'progress', area: 'Work', description: 'Shipped v1', sourceNoteId: 'm1' }],
      },
      {
        localDay: '2026-11-26',
        facts: [{ type: 'commitment', area: 'work', description: 'Review draft', sourceNoteId: 'm2' }],
      },
    ]);
    expect(result).toMatchObject({
      dayCount: 2,
      enoughFacts: true,
      counts: { progress: 1, commitment: 1 },
      recurringAreas: [{ area: 'work', days: ['2026-11-25', '2026-11-26'] }],
    });
    expect(result.facts.map(({ sourceNoteId }) => sourceNoteId)).toEqual(['m1', 'm2']);

    const sparse = aggregatePeriodFacts([
      {
        localDay: '2026-11-25',
        facts: [
          { type: 'activity', area: 'work', description: 'One', sourceNoteId: 'm3' },
          { type: 'reflection', area: 'work', description: 'Two', sourceNoteId: 'm4' },
        ],
      },
    ]);
    expect(sparse).toMatchObject({ dayCount: 1, enoughFacts: false, recurringAreas: [] });
    expect(sparse.counts).toMatchObject({ activity: 1, reflection: 1 });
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
