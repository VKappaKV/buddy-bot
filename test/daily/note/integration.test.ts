import { Effect } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../../d1-fixture.ts';
import { capture, cloudflareDiary } from '../../../src/diary/capture.ts';
import {
  createDailyNoteStore,
  InvalidDailyNoteRevision,
  type DailyNoteSource,
} from '../../../src/daily/note/store.ts';
import { correctDiaryEntry } from '../../../src/diary/correction.ts';
import {
  DailyFinalizationUnavailable,
  finalizeClosedDays,
  prepareEveningRecap,
} from '../../../src/daily/finalization.ts';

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
    const fixture = await createD1TestDatabase('daily-note-integration');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0008_diary_corrections.sql',
      '0017_daily_note_retry.sql',
      '0020_daily_note_facts.sql',
    ]);
    store = createDailyNoteStore(db);
  });

  afterEach(async () => {
    await mf.dispose();
  });

  async function captureEntry(input: {
    id: string;
    text: string;
    ownerId?: string;
    localDay?: string;
    sentAt?: number;
  }): Promise<void> {
    const ownerId = input.ownerId ?? ownerA;
    await Effect.runPromise(
      capture(
        {
          channel: 'telegram',
          id: input.id,
          userId: ownerId,
          text: input.text,
          sentAt: input.sentAt ?? sentAt,
          localDay: input.localDay ?? day,
        },
        undefined,
        { testUser: ownerId },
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

  it('reads legacy revisions with the default facts and rejects malformed stored payloads', async () => {
    const source = { messageId: 'legacy-source', sentAt, text: 'Una nota.' };
    await db
      .prepare('INSERT INTO daily_note_days VALUES (?, ?, 1, 1, NULL, NULL, NULL, NULL, NULL)')
      .bind(ownerA, day)
      .run();
    await db
      .prepare(
        'INSERT INTO daily_note_revisions (owner_id, local_day, input_version, finalized_at, source_snapshot_json, considerations_json) VALUES (?, ?, 1, ?, ?, ?)',
      )
      .bind(ownerA, day, sentAt, JSON.stringify([source]), '{"summary":"Nota del pilota."}')
      .run();
    expect(await store.readLatest(ownerA, day)).toMatchObject({
      sourceSnapshot: [source],
      considerations: { summary: 'Nota del pilota.' },
      facts: [],
    });

    for (const [snapshot, considerations, facts] of [
      ['[null]', '{"text":"Riepilogo"}', '[]'],
      ['[{"messageId":"m","sentAt":"yesterday","text":"Una nota."}]', '{"text":"Riepilogo"}', '[]'],
      [JSON.stringify([source]), '{"text":4}', '[]'],
      [JSON.stringify([source]), '{"text":"Riepilogo"}', '[{}]'],
      [JSON.stringify([source]), '{"text":"Riepilogo"}', '['],
    ]) {
      await db
        .prepare(
          'UPDATE daily_note_revisions SET source_snapshot_json=?, considerations_json=?, facts_json=? WHERE owner_id=? AND local_day=?',
        )
        .bind(snapshot, considerations, facts, ownerA, day)
        .run();
      expect(await store.readLatest(ownerA, day)).toBeNull();
      await expect(store.readRevision(ownerA, day, 1)).rejects.toBeInstanceOf(InvalidDailyNoteRevision);
    }

    await db
      .prepare('UPDATE daily_note_days SET final_version=0 WHERE owner_id=? AND local_day=?')
      .bind(ownerA, day)
      .run();
    const outcomes = await finalizeClosedDays({
      store,
      ownerId: ownerA,
      beforeLocalDay: beforeClosedDay,
      now: () => now,
      limit: 1,
      sourceLimit: 10,
      leaseMs: 1_000,
      provider: async () => ({ text: 'Una nuova considerazione.' }),
    });
    expect(outcomes).toEqual([{ ownerId: ownerA, localDay: day, version: 1, status: 'failed' }]);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
  });

  it('rejects orphaned and unreadable facts before storing or publishing a revision', async () => {
    await captureEntry({ id: 'grounded-source', text: 'Source note' });
    expect(await store.acquireLease(ownerA, day, 1, 'lease', now, 1000)).toBe(true);
    const input = {
      ownerId: ownerA,
      localDay: day,
      version: 1,
      token: 'lease',
      now,
      finalizedAt: now,
      sourceSnapshot: [{ messageId: 'grounded-source', sentAt, text: 'Source note' }],
      considerations: { text: 'Summary' },
    };
    for (const fact of [
      { type: 'progress' as const, description: 'Orphan', sourceNoteId: 'missing' },
      { type: 'progress' as const, description: '   ', sourceNoteId: 'grounded-source' },
      { type: 'progress' as const, description: 'a'.repeat(501), sourceNoteId: 'grounded-source' },
      { type: 'progress' as const, description: 'Fact', area: ' ', sourceNoteId: 'grounded-source' },
    ]) {
      expect(await store.prepareRevision({ ...input, facts: [fact] })).toBe(false);
      expect(await store.finalize({ ...input, facts: [fact] })).toBe(false);
    }
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await store.readRevision(ownerA, day, 1)).toBeNull();
  });

  it('bumps one owner/day version once when the same dated entry is concurrently redelivered', async () => {
    const entry = { ownerId: ownerA, id: 'capture-replay', localDay: day, sentAt, text: 'Una camminata.' };
    await Promise.all([captureEntry(entry), captureEntry(entry)]);

    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await store.readSources(ownerA, day, 10)).toEqual({
      rows: [{ messageId: entry.id, sentAt, text: entry.text }],
      overflow: false,
    });
  });

  it('keeps an evening revision unpublished and reuses it at closure without a second provider call', async () => {
    await captureEntry({
      id: 'evening-source',
      text: 'Una passeggiata.',
    });
    let providerCalls = 0;
    const provider = async () => {
      providerCalls++;
      return { text: 'La giornata include una passeggiata.' };
    };
    expect(
      await prepareEveningRecap({
        store,
        ownerId: ownerA,
        localDay: day,
        version: 1,
        now: () => now,
        provider,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toEqual({ text: 'La giornata include una passeggiata.', facts: [] });
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await store.readLatest(ownerA, day)).toBeNull();
    expect(
      await finalizeClosedDays({
        store,
        ownerId: ownerA,
        beforeLocalDay: beforeClosedDay,
        now: () => now,
        provider,
        limit: 10,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toMatchObject([{ status: 'finalized', version: 1 }]);
    expect(providerCalls).toBe(1);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 1 });
  });

  it('lets a corrected version replace an older evening draft at closure', async () => {
    await captureEntry({
      id: 'draft-source',
      text: 'Una passeggiata.',
    });
    let providerCalls = 0;
    const provider = async ({ sources }: { sources: readonly DailyNoteSource[] }) => {
      providerCalls++;
      expect(sources).toEqual([{ messageId: 'draft-source', sentAt, text: 'Una passeggiata corretta.' }]);
      return { text: 'La giornata include una passeggiata corretta.' };
    };
    await expect(
      prepareEveningRecap({
        store,
        ownerId: ownerA,
        localDay: day,
        version: 1,
        now: () => now,
        provider: async () => ({ text: 'La giornata include una passeggiata.' }),
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).resolves.toMatchObject({ text: 'La giornata include una passeggiata.' });
    expect(
      await correctDiaryEntry(db, {
        ownerId: ownerA,
        sourceMessageId: 'draft-source',
        commandId: 'correct-draft',
        text: 'Una passeggiata corretta.',
        at: now + 1,
      }),
    ).toBe('corrected');

    expect(
      await finalizeClosedDays({
        store,
        ownerId: ownerA,
        beforeLocalDay: beforeClosedDay,
        now: () => now + 2,
        provider,
        limit: 10,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toMatchObject([{ status: 'finalized', version: 2 }]);
    expect(providerCalls).toBe(1);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 2, final_version: 2 });
    expect(await store.readLatest(ownerA, day)).toMatchObject({
      version: 2,
      sourceSnapshot: [{ messageId: 'draft-source', sentAt, text: 'Una passeggiata corretta.' }],
      considerations: { text: 'La giornata include una passeggiata corretta.' },
    });
  });

  it('only treats an existing revision as prepared while the current lease fence still holds', async () => {
    await captureEntry({ id: 'fenced-draft', text: 'Una nota.' });
    const draft = {
      ownerId: ownerA,
      localDay: day,
      version: 1,
      token: 'draft-lease',
      now,
      finalizedAt: now,
      sourceSnapshot: [{ messageId: 'fenced-draft', sentAt, text: 'Una nota.' }],
      considerations: { text: 'La nota descrive una giornata semplice.' },
      facts: [],
    };
    expect(await store.acquireLease(ownerA, day, 1, draft.token, now, 10_000)).toBe(true);
    expect(await store.prepareRevision(draft)).toBe(true);
    await store.releaseLease(ownerA, day, draft.token);
    expect(await store.prepareRevision(draft)).toBe(false);

    await correctDiaryEntry(db, {
      ownerId: ownerA,
      sourceMessageId: 'fenced-draft',
      commandId: 'fenced-draft-correction',
      text: 'La nota è corretta.',
      at: now + 1,
    });
    expect(await store.readRevision(ownerA, day, 1)).toBeNull();
    expect(await store.readRevision(ownerA, day, 2)).toBeNull();
  });

  it('publishes the current draft without a provider and skips an older day without a draft', async () => {
    await captureEntry({
      id: 'without-draft',
      text: 'Una nota vecchia.',
    });
    await captureEntry({
      id: 'with-draft',
      localDay: nextDay,
      sentAt: sentAt + 24 * 60 * 60_000,
      text: 'Una nota più recente.',
    });
    const text = 'La giornata più recente ha una nota.';
    await expect(
      prepareEveningRecap({
        store,
        ownerId: ownerA,
        localDay: nextDay,
        version: 1,
        now: () => now,
        provider: async () => ({ text }),
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).resolves.toMatchObject({ text });

    expect(
      await finalizeClosedDays({
        store,
        ownerId: ownerA,
        beforeLocalDay: beforeClosedDay,
        now: () => now + 1,
        limit: 1,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toMatchObject([{ localDay: nextDay, status: 'finalized', version: 1 }]);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 0 });
    expect(await currentVersions(ownerA, nextDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(await store.readLatest(ownerA, nextDay)).toMatchObject({ version: 1, considerations: { text } });
  });

  it('prioritizes a prepared day while the provider is unavailable, then resumes older days', async () => {
    await captureEntry({
      id: 'unprepared-old',
      text: 'Una nota vecchia.',
    });
    await captureEntry({
      id: 'prepared-new',
      localDay: nextDay,
      sentAt: sentAt + 24 * 60 * 60_000,
      text: 'Una nota più recente.',
    });
    await prepareEveningRecap({
      store,
      ownerId: ownerA,
      localDay: nextDay,
      version: 1,
      now: () => now,
      provider: async () => ({ text: 'La giornata più recente ha una nota.' }),
      sourceLimit: 20,
      leaseMs: 10_000,
    });

    let unavailableProviderCalls = 0;
    expect(
      await finalizeClosedDays({
        store,
        ownerId: ownerA,
        beforeLocalDay: beforeClosedDay,
        now: () => now + 1,
        provider: async () => {
          unavailableProviderCalls++;
          throw new DailyFinalizationUnavailable();
        },
        limit: 1,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toMatchObject([{ localDay: nextDay, status: 'finalized', version: 1 }]);
    expect(unavailableProviderCalls).toBe(0);

    expect(
      await finalizeClosedDays({
        store,
        ownerId: ownerA,
        beforeLocalDay: beforeClosedDay,
        now: () => now + 2,
        provider: async () => ({ text: 'La giornata precedente ha una nota.' }),
        limit: 1,
        sourceLimit: 20,
        leaseMs: 10_000,
      }),
    ).toMatchObject([{ localDay: day, status: 'finalized', version: 1 }]);
    expect(await currentVersions(ownerA, day)).toEqual({ input_version: 1, final_version: 1 });
    expect(await currentVersions(ownerA, nextDay)).toEqual({ input_version: 1, final_version: 1 });
  });

  it('records a no-op correction so its replay cannot revert a newer edit', async () => {
    await captureEntry({ id: 'correction-replay', text: 'A' });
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
    await captureEntry({ id: 'a-closed', text: 'A' });
    await captureEntry({ ownerId: ownerB, id: 'b-closed', text: 'B' });
    await captureEntry({ id: 'a-open', localDay: beforeClosedDay, text: 'Open' });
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
      id: firstSource.messageId,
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
      facts: [],
      stale: false,
    });

    await captureEntry({
      id: 'late-source',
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
        facts: [
          {
            type: 'reflection',
            description: 'Ha aggiunto un dettaglio alla giornata.',
            sourceNoteId: firstSource.messageId,
          },
        ],
      }),
    ).toBe(true);

    expect(await store.readLatest(ownerA, day)).toEqual({
      ownerId: ownerA,
      localDay: day,
      version: 3,
      finalizedAt: now + 5,
      sourceSnapshot: freshSources,
      considerations: { summary: 'Nota aggiornata.' },
      facts: [
        {
          type: 'reflection',
          description: 'Ha aggiunto un dettaglio alla giornata.',
          sourceNoteId: firstSource.messageId,
        },
      ],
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
    await captureEntry({ id: 'lease-source', text: 'Nota.' });
    expect(await store.acquireLease(ownerA, day, 1, 'first-claim', now, 5_000)).toBe(true);
    expect(await store.acquireLease(ownerA, day, 1, 'early-reclaim', now + 4_999, 5_000)).toBe(false);
    expect(await store.acquireLease(ownerA, day, 1, 'expired-reclaim', now + 5_000, 5_000)).toBe(true);
  });

  it('defers exactly to the retry boundary and fences stale leases and versions', async () => {
    await captureEntry({
      id: 'retry-source',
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
      id: 'corrected-source',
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
      id: 'newer-correction',
      sentAt: sentAt + 2,
      text: 'Altra correzione.',
    });
    expect(await store.listEligibleClosedDays(ownerA, beforeClosedDay, retryAt + 4, 10)).toEqual([
      { ownerId: ownerA, localDay: day, inputVersion: 3, finalVersion: 0 },
    ]);
  });

  it('lets a source version from the previous Worker revision bypass an older retry', async () => {
    await captureEntry({ id: 'legacy-source', text: 'Prima nota.' });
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
