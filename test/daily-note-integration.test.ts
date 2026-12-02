import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Effect } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { capture, cloudflareDiary } from '../src/capture.ts';
import { createDailyNoteStore, type DailyNoteSource } from '../src/daily-note-store.ts';
import { correctDiaryEntry } from '../src/diary-correction.ts';

const ownerA = 'daily-note-owner-a';
const ownerB = 'daily-note-owner-b';
const day = '2026-11-29';
const nextDay = '2026-11-30';
const beforeClosedDay = '2026-12-01';
const sentAt = Date.parse('2026-11-29T18:45:00.000Z');
const now = Date.parse('2026-12-01T12:00:00.000Z');

describe('daily-note store with real capture and Miniflare D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let store: ReturnType<typeof createDailyNoteStore>;

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'daily-note-integration' },
    });
    db = await mf.getD1Database('DB');
    for (const migrationName of [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0008_diary_corrections.sql',
      '0017_daily_note_retry.sql',
    ]) {
      const migration = await readFile(new URL(`../migrations/${migrationName}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    store = createDailyNoteStore(db);
  });

  afterEach(async () => {
    await mf.dispose();
  });

  async function captureEntry(input: {
    ownerId: string;
    id: string;
    localDay: string;
    sentAt: number;
    text: string;
  }): Promise<void> {
    await Effect.runPromise(
      capture(
        {
          channel: 'telegram',
          id: input.id,
          userId: input.ownerId,
          text: input.text,
          sentAt: input.sentAt,
          localDay: input.localDay,
        },
        undefined,
        { testUser: input.ownerId },
        async () => undefined,
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(db))),
    );
  }

  async function currentVersions(ownerId: string, localDay: string) {
    return db
      .prepare('SELECT input_version, final_version FROM daily_note_days WHERE owner_id=? AND local_day=?')
      .bind(ownerId, localDay)
      .first<{ input_version: number; final_version: number }>();
  }

  it('bumps one owner/day version once when the same dated entry is concurrently redelivered', async () => {
    const entry = { ownerId: ownerA, id: 'capture-replay', localDay: day, sentAt, text: 'Una camminata.' };
    await Promise.all([captureEntry(entry), captureEntry(entry)]);

    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await store.readSources(ownerA, day, 10)).toEqual({
      rows: [{ messageId: entry.id, sentAt, text: entry.text }],
      overflow: false,
    });
  });

  it('records a no-op correction so its replay cannot revert a newer edit', async () => {
    await captureEntry({ ownerId: ownerA, id: 'correction-replay', localDay: day, sentAt, text: 'A' });
    const noOp = {
      ownerId: ownerA,
      sourceMessageId: 'correction-replay',
      commandId: 'no-op-command',
      text: 'A',
      at: now,
    };

    expect(await correctDiaryEntry(db, noOp)).toBe('unchanged');
    expect(await correctDiaryEntry(db, { ...noOp, commandId: 'edit-command', text: 'B', at: now + 1 })).toBe(
      'corrected',
    );
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 2, final_version: 0 });

    expect(await correctDiaryEntry(db, noOp)).toBe('replay');
    expect(await store.readSources(ownerA, day, 10)).toEqual({
      rows: [{ messageId: 'correction-replay', sentAt, text: 'B' }],
      overflow: false,
    });
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 2, final_version: 0 });
  });

  it('lists only closed unread days belonging to the requested owner', async () => {
    await captureEntry({ ownerId: ownerA, id: 'a-closed', localDay: day, sentAt, text: 'A' });
    await captureEntry({ ownerId: ownerB, id: 'b-closed', localDay: day, sentAt, text: 'B' });
    await captureEntry({ ownerId: ownerA, id: 'a-open', localDay: beforeClosedDay, sentAt, text: 'Open' });
    await store.acquireLease(ownerA, day, 1, 'held', now, 60_000);

    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, now, 20)).toEqual([]);
    expect(await store.listEligibleClosedDays(ownerB, beforeClosedDay, now, 20)).toEqual([
      { ownerId: ownerB, localDay: day, inputVersion: 1, finalVersion: 0 },
    ]);
    expect(await store.listEligibleClosedDays(ownerA, nextDay, now, 20)).toEqual([]);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, now + 60_000, 20)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 1, finalVersion: 0 },
    ]);
  });

  it('finalizes the initial note, invalidates its lease on a late source, rejects stale work, then commits a new revision', async () => {
    const firstSource: DailyNoteSource = { messageId: 'first', sentAt, text: 'Prima nota.' };
    await captureEntry({
      ownerId: ownerA,
      id: firstSource.messageId,
      localDay: day,
      sentAt,
      text: firstSource.text,
    });
    await captureEntry({
      ownerId: ownerB,
      id: 'other-owner-source',
      localDay: day,
      sentAt,
      text: 'Altro proprietario.',
    });
    await captureEntry({
      ownerId: ownerA,
      id: 'other-day-source',
      localDay: nextDay,
      sentAt,
      text: 'Altro giorno.',
    });

    expect(await store.acquireLease(ownerA, day, 1, 'initial-lease', now, 10_000)).toBe(true);
    expect(
      await store.finalize({
        ownerId: ownerA,
        localDay: day,
        version: 1,
        token: 'initial-lease',
        now: now + 1,
        finalizedAt: now + 1,
        sourceSnapshot: [firstSource],
        considerations: { summary: 'Giornata tranquilla.' },
      }),
    ).toBe(true);
    expect(await store.readLatest(ownerA, day)).toEqual({
      ownerId: ownerA,
      localDay: day,
      version: 1,
      finalizedAt: now + 1,
      sourceSnapshot: [firstSource],
      considerations: { summary: 'Giornata tranquilla.' },
      stale: false,
    });

    await captureEntry({
      ownerId: ownerA,
      id: 'late-source',
      localDay: day,
      sentAt: sentAt + 1_000,
      text: 'Un dettaglio aggiunto dopo.',
    });
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 2, final_version: 1 });
    expect(await currentVersions(ownerB, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await currentVersions(ownerA, nextDay)).toEqual({ input_version: 1, final_version: 0 });
    expect(await store.readLatest(ownerA, day)).toMatchObject({ version: 1, stale: true });
    expect(await store.acquireLease(ownerA, day, 2, 'stale-lease', now + 2, 10_000)).toBe(true);

    const correction = db
      .prepare('UPDATE diary SET text=? WHERE channel=? AND message_id=? AND owner=? AND text<>?')
      .bind('Prima nota corretta.', 'telegram', firstSource.messageId, ownerA, 'Prima nota corretta.');
    const dirty = store.dirtyStatement(ownerA, day);
    expect(dirty).not.toBeNull();
    await db.batch([correction, dirty!]);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 3, final_version: 1 });

    const freshSources = (await store.readSources(ownerA, day, 10)).rows;
    expect(freshSources).toEqual([
      { messageId: firstSource.messageId, sentAt, text: 'Prima nota corretta.' },
      { messageId: 'late-source', sentAt: sentAt + 1_000, text: 'Un dettaglio aggiunto dopo.' },
    ]);
    expect(
      await store.finalize({
        ownerId: ownerA,
        localDay: day,
        version: 2,
        token: 'stale-lease',
        now: now + 4,
        finalizedAt: now + 4,
        sourceSnapshot: freshSources,
        considerations: { summary: 'Obsoleto.' },
      }),
    ).toBe(false);
    expect(await store.acquireLease(ownerA, day, 3, 'new-lease', now + 4, 10_000)).toBe(true);
    expect(
      await store.finalize({
        ownerId: ownerA,
        localDay: day,
        version: 3,
        token: 'new-lease',
        now: now + 5,
        finalizedAt: now + 5,
        sourceSnapshot: freshSources,
        considerations: { summary: 'Nota aggiornata.' },
      }),
    ).toBe(true);

    expect(await store.readLatest(ownerA, day)).toEqual({
      ownerId: ownerA,
      localDay: day,
      version: 3,
      finalizedAt: now + 5,
      sourceSnapshot: freshSources,
      considerations: { summary: 'Nota aggiornata.' },
      stale: false,
    });
    const revisions = await db
      .prepare(
        'SELECT input_version FROM daily_note_revisions WHERE owner_id=? AND local_day=? ORDER BY input_version',
      )
      .bind(ownerA, day)
      .all<{ input_version: number }>();
    expect(revisions.results.map((row) => row.input_version)).toEqual([1, 3]);
  });

  it('allows an expired lease to be acquired again for the same pending version', async () => {
    await captureEntry({ ownerId: ownerA, id: 'lease-source', localDay: day, sentAt, text: 'Nota.' });
    expect(await store.acquireLease(ownerA, day, 1, 'first-claim', now, 5_000)).toBe(true);
    expect(await store.acquireLease(ownerA, day, 1, 'early-reclaim', now + 4_999, 5_000)).toBe(false);
    expect(await store.acquireLease(ownerA, day, 1, 'expired-reclaim', now + 5_000, 5_000)).toBe(true);
  });

  it('defers exactly to the retry boundary and fences stale leases and versions', async () => {
    await captureEntry({
      ownerId: ownerA,
      id: 'retry-source',
      localDay: day,
      sentAt,
      text: 'Nota da finalizzare.',
    });
    const retryAt = now + 5 * 60_000;
    expect(await store.acquireLease(ownerA, day, 1, 'retry-token', now, 60_000)).toBe(true);
    expect(await store.deferRetry(ownerA, day, 1, 'retry-token', now + 1, retryAt)).toBe(true);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt - 1, 10)).toEqual([]);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 1, finalVersion: 0 },
    ]);

    expect(await store.acquireLease(ownerA, day, 1, 'stale-retry-token', retryAt, 60_000)).toBe(true);
    await captureEntry({
      ownerId: ownerA,
      id: 'corrected-source',
      localDay: day,
      sentAt: sentAt + 1,
      text: 'Correzione.',
    });
    expect(
      await store.deferRetry(ownerA, day, 1, 'stale-retry-token', retryAt + 1, retryAt + 5 * 60_000),
    ).toBe(false);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt + 1, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 2, finalVersion: 0 },
    ]);

    expect(await store.acquireLease(ownerA, day, 2, 'new-version-token', retryAt + 2, 60_000)).toBe(true);
    expect(
      await store.deferRetry(ownerA, day, 2, 'new-version-token', retryAt + 3, retryAt + 5 * 60_000),
    ).toBe(true);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt + 4, 10)).toEqual([]);
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt + 5 * 60_000, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 2, finalVersion: 0 },
    ]);

    await captureEntry({
      ownerId: ownerA,
      id: 'newer-correction',
      localDay: day,
      sentAt: sentAt + 2,
      text: 'Altra correzione.',
    });
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt + 4, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 3, finalVersion: 0 },
    ]);
  });

  it('lets a source version from the previous Worker revision bypass an older retry', async () => {
    await captureEntry({ ownerId: ownerA, id: 'legacy-source', localDay: day, sentAt, text: 'Prima nota.' });
    const retryAt = now + 5 * 60_000;
    expect(await store.acquireLease(ownerA, day, 1, 'old-version', now, 60_000)).toBe(true);
    expect(await store.deferRetry(ownerA, day, 1, 'old-version', now + 1, retryAt)).toBe(true);

    // The previous Worker updates the version and lease fields without touching the newer retry columns.
    await db
      .prepare(
        'UPDATE daily_note_days SET input_version=input_version+1, overflow_version=NULL, lease_token=NULL, lease_expires_at=NULL WHERE owner_id=? AND local_day=?',
      )
      .bind(ownerA, day)
      .run();
    expect(
      await db
        .prepare('SELECT retry_version, retry_after FROM daily_note_days WHERE owner_id=? AND local_day=?')
        .bind(ownerA, day)
        .first(),
    ).toEqual({ retry_version: 1, retry_after: retryAt });
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, now + 2, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 2, finalVersion: 0 },
    ]);
    expect(await store.acquireLease(ownerA, day, 2, 'new-version', now + 2, 60_000)).toBe(true);
  });
});
