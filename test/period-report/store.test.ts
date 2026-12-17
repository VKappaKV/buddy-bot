import { showStatus } from '../../src/diary/status-command.ts';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPeriodReportStore } from '../../src/period-report/store.ts';
import {
  aggregatePeriodFacts,
  handlePeriodReport,
  refreshPeriodReport,
} from '../../src/period-report/command.ts';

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
      '0019_tasks.sql',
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
        '[{"messageId":"m1","sentAt":10,"text":"Note"}]',
        '{"text":"Done"}',
        '[{"type":"progress","area":"work","description":"Shipped v1","sourceNoteId":"m1"}]',
      )
      .run();
  });

  afterEach(async () => {
    await mf.dispose();
  });

  it('serves a current report in one database transaction and rejects a malformed source revision', async () => {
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
    const batch = vi.fn((statements: D1PreparedStatement[]) => statements);
    const input = {
      store: createPeriodReportStore({
        prepare,
        batch: <T>(statements: D1PreparedStatement[]) => db.batch<T>(batch(statements)),
      }),
      ownerId,
      range,
      today: range.endDayExclusive,
    };
    expect(await refreshPeriodReport(input)).toMatchObject({ status: 'current' });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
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
        '[{"messageId":"m2","sentAt":10,"text":"Note"}]',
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

  it('uses the same validated revision for real D1 status and period evidence', async () => {
    const input = { db, ownerId, area: 'work', localDay: '2026-12-01' };
    expect(await showStatus(input)).toContain('Shipped v1');
    expect(await showStatus(input)).toContain('fonte appunto m1');
    await db
      .prepare('UPDATE daily_note_revisions SET facts_json=? WHERE owner_id=?')
      .bind('[{"type":"progress","area":"work","description":"Ghost","sourceNoteId":"missing"}]', ownerId)
      .run();
    expect(await showStatus(input)).not.toContain('Ghost');
    expect(await showStatus(input)).toContain('nessuna nei dati disponibili');
    expect(await store.readSources(ownerId, range)).toMatchObject({ status: 'blocked' });
    await db
      .prepare('UPDATE daily_note_revisions SET facts_json=? WHERE owner_id=?')
      .bind(
        '[{"type":"progress","area":"work","description":"  Shipped   v1  ","sourceNoteId":"m1"}]',
        ownerId,
      )
      .run();
    expect(await showStatus(input)).toContain('Shipped v1');
    expect((await store.readSources(ownerId, range)).days[0]?.facts[0]?.description).toBe('Shipped v1');
    await db
      .prepare('UPDATE daily_note_revisions SET source_snapshot_json=? WHERE owner_id=?')
      .bind('[null]', ownerId)
      .run();
    expect(await showStatus(input)).toContain('nessuna nei dati disponibili');
    await db
      .prepare(
        'UPDATE daily_note_revisions SET source_snapshot_json=?, considerations_json=?, facts_json=? WHERE owner_id=?',
      )
      .bind('[{"messageId":"m1","sentAt":10,"text":"Note"}]', '{"summary":"Legacy summary"}', '[]', ownerId)
      .run();
    expect(await showStatus(input)).toContain('nessuna nei dati disponibili');
    expect(await store.readSources(ownerId, range)).toMatchObject({
      status: 'ready',
      days: [{ body: { summary: 'Legacy summary' }, facts: [] }],
    });
  });

  it('reads a monthly report with more than 2 MB of legitimate source snapshots', async () => {
    const month = { cadence: 'month' as const, startDay: '2026-11-01', endDayExclusive: '2026-12-01' };
    const snapshot = JSON.stringify([{ messageId: 'large', sentAt: 10, text: 'a'.repeat(800_000) }]);
    for (const localDay of ['2026-11-01', '2026-11-02', '2026-11-03']) {
      await db.batch([
        db
          .prepare(
            'INSERT INTO daily_note_days (owner_id,local_day,input_version,final_version) VALUES (?,?,1,1)',
          )
          .bind(ownerId, localDay),
        db
          .prepare(
            'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,1,10,?,?)',
          )
          .bind(ownerId, localDay, snapshot, '{"text":"Large valid note"}'),
      ]);
    }
    expect(snapshot.length * 3).toBeGreaterThan(2 * 1024 * 1024);
    expect(await refreshPeriodReport({ store, ownerId, range: month, today: '2026-12-01' })).toMatchObject({
      status: 'current',
    });
    expect(await store.readLatest(ownerId, month)).toMatchObject({ stale: false });
  });

  it.each(['week', 'month'] as const)(
    'renders real D1 %s legacy summaries and empty facts',
    async (cadence) => {
      await db
        .prepare("UPDATE daily_note_revisions SET considerations_json=?, facts_json='[]' WHERE owner_id=?")
        .bind('{"summary":"Legacy daily summary"}', ownerId)
        .run();
      const result = await handlePeriodReport({
        store,
        ownerId,
        cadence,
        today: '2026-12-01',
        args: '2026-11-25',
      });
      expect(result).toContain('Legacy daily summary');
      expect(result).toContain('aggiornato');
      expect(result).toContain('Non ci sono fatti classificati');
      expect(result).not.toContain('undefined');
    },
  );

  it.each([
    ['source_snapshot_json', '[null]'],
    ['source_snapshot_json', '[{"messageId":"m1","sentAt":"bad","text":"Note"}]'],
    ['considerations_json', '{"text":4}'],
    ['facts_json', '[{"type":"progress","description":"Ghost","sourceNoteId":"absent"}]'],
    ['facts_json', '[{"type":"progress","description":"Ghost"}]'],
  ])('invalidates an existing report after same-version corruption of %s', async (column, value) => {
    expect(await refreshPeriodReport({ store, ownerId, range, today: range.endDayExclusive })).toMatchObject({
      status: 'current',
    });
    // Columns are constants supplied only by this test table.
    await db
      .prepare(`UPDATE daily_note_revisions SET ${column}=? WHERE owner_id=?`)
      .bind(value, ownerId)
      .run();
    expect(await store.readSources(ownerId, range)).toMatchObject({ status: 'blocked' });
    expect(await store.readLatest(ownerId, range)).toBeNull();
    expect(await refreshPeriodReport({ store, ownerId, range, today: range.endDayExclusive })).toMatchObject({
      status: 'pending',
      reason: 'blocked',
    });
  });

  it.each(['week', 'month'] as const)(
    'does not cite a cached %s fact disproved by its same-version snapshot',
    async (cadence) => {
      const input = { store, ownerId, cadence, today: '2026-12-01', args: '2026-11-25' };
      expect(await handlePeriodReport(input)).toContain('(appunto m1)');
      await db
        .prepare('UPDATE daily_note_revisions SET source_snapshot_json=? WHERE owner_id=?')
        .bind('[{"messageId":"real","sentAt":10,"text":"Actual note"}]', ownerId)
        .run();
      const blocked = await handlePeriodReport(input);
      expect(blocked).not.toContain('(appunto m1)');
      expect(blocked).not.toContain('aggiornato');
      await db
        .prepare("UPDATE daily_note_revisions SET facts_json='[]' WHERE owner_id=?")
        .bind(ownerId)
        .run();
      const emptyFacts = await handlePeriodReport(input);
      expect(emptyFacts).not.toContain('(appunto m1)');
      expect(emptyFacts).not.toContain('aggiornato');
    },
  );

  it.each(['week', 'month'] as const)(
    'rejects a cached %s report with reference versions contradicting its source key',
    async (cadence) => {
      const input = { store, ownerId, cadence, today: '2026-12-01', args: '2026-11-25' };
      expect(await handlePeriodReport(input)).toContain('(appunto m1)');
      await db
        .prepare('UPDATE period_report_revisions SET references_json=? WHERE owner_id=?')
        .bind('[{"day":"2026-11-25","version":99,"sources":["m1"]}]', ownerId)
        .run();
      expect(await handlePeriodReport(input)).not.toContain('(appunto m1)');
    },
  );

  it.each(['week', 'month'] as const)(
    'does not trust %s report evidence when its day is absent or not finalized',
    async (cadence) => {
      const input = { store, ownerId, cadence, today: '2026-12-01', args: '2026-11-25' };
      expect(await handlePeriodReport(input)).toContain('(appunto m1)');
      await db.batch([
        db.prepare('DELETE FROM daily_note_revisions WHERE owner_id=?').bind(ownerId),
        db.prepare('DELETE FROM daily_note_days WHERE owner_id=?').bind(ownerId),
      ]);
      expect(await handlePeriodReport(input)).not.toContain('(appunto m1)');
      await db
        .prepare(
          'INSERT INTO daily_note_days (owner_id,local_day,input_version,final_version) VALUES (?,?,1,0)',
        )
        .bind(ownerId, '2026-11-25')
        .run();
      expect(await handlePeriodReport(input)).not.toContain('(appunto m1)');
    },
  );

  it.each(['week', 'month'] as const)(
    'keeps a legitimate historical %s report when its daily version is superseded',
    async (cadence) => {
      const input = { store, ownerId, cadence, today: '2026-12-01', args: '2026-11-25' };
      expect(await handlePeriodReport(input)).toContain('(appunto m1)');
      await db
        .prepare('UPDATE daily_note_days SET input_version=3,final_version=2 WHERE owner_id=?')
        .bind(ownerId)
        .run();
      await db
        .prepare(
          'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,2,11,?,?)',
        )
        .bind(
          ownerId,
          '2026-11-25',
          '[{"messageId":"real","sentAt":10,"text":"Actual note"}]',
          '{"text":"Newer revision"}',
        )
        .run();
      const previous = await handlePeriodReport(input);
      expect(previous).toContain('Report precedente non aggiornato');
      expect(previous).toContain('(appunto m1)');
      expect(previous).not.toContain(' · aggiornato');
    },
  );

  it.each(
    (['week', 'month'] as const).flatMap((cadence) =>
      (
        [
          'missing-id',
          'missing-revision',
          'malformed-snapshot',
          'different-snapshot',
          'different-fact',
        ] as const
      ).map((scenario) => ({ cadence, scenario })),
    ),
  )('rejects $cadence historical evidence with $scenario', async ({ cadence, scenario }) => {
    const input = { store, ownerId, cadence, today: '2026-12-01', args: '2026-11-25' };
    expect(await handlePeriodReport(input)).toContain('(appunto m1)');
    await db
      .prepare('UPDATE daily_note_days SET input_version=3,final_version=2 WHERE owner_id=?')
      .bind(ownerId)
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json) VALUES (?,?,2,11,?,?)',
      )
      .bind(
        ownerId,
        '2026-11-25',
        '[{"messageId":"real","sentAt":10,"text":"Actual note"}]',
        '{"text":"Newer revision"}',
      )
      .run();
    if (scenario === 'missing-id') {
      await db
        .prepare('UPDATE period_report_revisions SET body_json=?,references_json=? WHERE owner_id=?')
        .bind(
          JSON.stringify({
            text: 'Ghost (appunto missing)',
            facts: [{ day: '2026-11-25', type: 'progress', description: 'Ghost', sourceNoteId: 'missing' }],
          }),
          '[{"day":"2026-11-25","version":1,"sources":["missing"]}]',
          ownerId,
        )
        .run();
    } else if (scenario === 'missing-revision') {
      await db
        .prepare('DELETE FROM daily_note_revisions WHERE owner_id=? AND input_version=1')
        .bind(ownerId)
        .run();
    } else if (scenario === 'different-fact') {
      await db
        .prepare('UPDATE daily_note_revisions SET facts_json=? WHERE owner_id=? AND input_version=1')
        .bind(
          '[{"type":"progress","area":"work","description":"Different fact","sourceNoteId":"m1"}]',
          ownerId,
        )
        .run();
    } else {
      await db
        .prepare(
          'UPDATE daily_note_revisions SET source_snapshot_json=? WHERE owner_id=? AND input_version=1',
        )
        .bind(
          scenario === 'malformed-snapshot' ? '{' : '[{"messageId":"real","sentAt":10,"text":"Actual note"}]',
          ownerId,
        )
        .run();
    }
    const reportRange =
      cadence === 'week' ? range : { cadence, startDay: '2026-11-01', endDayExclusive: '2026-12-01' };
    expect(await store.readLatest(ownerId, reportRange)).toBeNull();
    const text = await handlePeriodReport(input);
    expect(text).toContain('in attesa');
    expect(text).not.toContain('appunto m1');
    expect(text).not.toContain('appunto missing');
    expect(text).not.toContain('Ghost');
  });

  it.each(['source_key', 'references_json'] as const)(
    'fails closed on malformed historical report %s',
    async (column) => {
      await handlePeriodReport({ store, ownerId, cadence: 'week', today: '2026-12-01', args: '2026-11-25' });
      await db
        .prepare('UPDATE daily_note_days SET input_version=3,final_version=2 WHERE owner_id=?')
        .bind(ownerId)
        .run();
      await db
        .prepare(`UPDATE period_report_revisions SET ${column}=? WHERE owner_id=?`)
        .bind(column === 'source_key' ? 'facts-v1:[' : '[', ownerId)
        .run();
      const prepare = vi.fn(db.prepare.bind(db));
      const readingStore = createPeriodReportStore({ prepare, batch: db.batch.bind(db) });
      expect(await readingStore.readLatest(ownerId, range)).toBeNull();
      expect(prepare).toHaveBeenCalledTimes(2);
    },
  );

  it('never displays an older report containing an ungrounded fact, even when stale', async () => {
    const sources = await store.readSources(ownerId, range);
    await store.write({
      ownerId,
      range,
      sourceKey: sources.sourceKey!,
      generatedAt: 20,
      body: {
        text: 'Ghost (appunto missing)',
        facts: [{ day: '2026-11-25', type: 'progress', description: 'Ghost', sourceNoteId: 'missing' }],
      },
      references: [{ day: '2026-11-25', version: 1, sources: ['m1'] }],
    });
    await db.prepare('UPDATE daily_note_days SET input_version=2 WHERE owner_id=?').bind(ownerId).run();
    expect(await store.readLatest(ownerId, range)).toBeNull();
    const text = await handlePeriodReport({
      store,
      ownerId,
      cadence: 'week',
      today: '2026-12-01',
      args: '2026-11-25',
    });
    expect(text).not.toContain('Ghost');
    expect(text).not.toContain('missing');
    expect(text).toContain('in attesa');
  });

  it('rejects a write when a new day arrives between source validation and the atomic write', async () => {
    const sources = await store.readSources(ownerId, range);
    const racingStore = createPeriodReportStore({
      prepare: db.prepare.bind(db),
      batch: async (statements) => {
        await db
          .prepare(
            'INSERT INTO daily_note_days (owner_id,local_day,input_version,final_version) VALUES (?,?,1,0)',
          )
          .bind(ownerId, '2026-11-26')
          .run();
        return db.batch(statements);
      },
    });
    expect(
      await racingStore.write({
        ownerId,
        range,
        sourceKey: sources.sourceKey!,
        generatedAt: 20,
        body: { text: 'raced' },
        references: [],
      }),
    ).toBe(false);
    expect(await store.readLatest(ownerId, range)).toBeNull();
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
      .bind(ownerId, '2026-11-25', '[{"messageId":"m2","sentAt":10,"text":"Note"}]', '{"summary":"v10"}')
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
      .bind(ownerId, '2026-11-25', '[{"messageId":"m3","sentAt":10,"text":"Note"}]', '{"summary":"v11"}')
      .run();
    expect(await store.readLatest(ownerId, range)).toMatchObject({
      sourceKey: v10.sourceKey,
      stale: true,
      body: { summary: 'v10' },
    });
  });
});
