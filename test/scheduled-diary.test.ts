import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Effect } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capture, cloudflareDiary } from '../src/capture.ts';
import { correctDiaryEntry } from '../src/diary-correction.ts';
import { periodRangeForDay } from '../src/period-report-command.ts';
import { createPeriodReportStore } from '../src/period-report-store.ts';
import pilotFaultProvider from '../src/pilot-fault-provider.ts';
import worker from '../src/worker.ts';

const ownerId = 'scheduled-diary-owner';
const priorDay = '2026-11-30';
const today = '2026-12-01';
const now = Date.parse('2026-12-01T10:00:00.000Z');

describe('scheduled daily diary finalization with Miniflare D1', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  let requests: Array<Record<string, unknown>>;

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'scheduled-diary-integration' },
    });
    db = await mf.getD1Database('DB');
    for (const migrationName of [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0005_reminders.sql',
      '0006_daily_notes.sql',
      '0008_diary_corrections.sql',
      '0009_period_reports.sql',
      '0017_daily_note_retry.sql',
      '0018_daily_summarizer_gate.sql',
    ]) {
      const migration = await readFile(new URL(`../migrations/${migrationName}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    await db
      .prepare('INSERT INTO test_owners (channel, user_id) VALUES (?, ?)')
      .bind('telegram', ownerId)
      .run();
    requests = [];
    vi.useFakeTimers({ now: new Date(now) });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await mf.dispose();
  });

  async function captureEntry(id: string, localDay: string, sentAt: number, text: string): Promise<void> {
    await Effect.runPromise(
      capture(
        { channel: 'telegram', id, userId: ownerId, text, sentAt, localDay },
        undefined,
        { testUser: ownerId },
        async () => undefined,
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(db))),
    );
  }

  async function versions(localDay: string) {
    return db
      .prepare('SELECT input_version, final_version FROM daily_note_days WHERE owner_id=? AND local_day=?')
      .bind(ownerId, localDay)
      .first<{ input_version: number; final_version: number }>();
  }

  it('finalizes the closed day, leaves today open, then records a corrected revision on the next schedule', async () => {
    const sourceId = 'prior-day-entry';
    await captureEntry(
      sourceId,
      priorDay,
      Date.parse('2026-11-30T18:00:00.000Z'),
      'Ho fatto una passeggiata.',
    );
    await captureEntry('today-entry', today, Date.parse('2026-12-01T09:00:00.000Z'), 'Oggi è iniziato bene.');

    const summarizer = {
      async fetch(_input: RequestInfo | URL, init?: RequestInit) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        const revision = body.version === 1 ? 'Prima sintesi.' : 'Sintesi aggiornata dopo la correzione.';
        return Response.json({ text: revision });
      },
    };
    const env = {
      DB: db,
      DAILY_SUMMARIZER: summarizer,
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
    } as never;

    await worker.scheduled!({} as never, env);

    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(await versions(today)).toEqual({ input_version: 1, final_version: 0 });
    const reports = createPeriodReportStore(db);
    expect(await reports.readLatest(ownerId, periodRangeForDay('month', priorDay))).toMatchObject({
      body: { text: expect.stringContaining('Prima sintesi.') },
      stale: false,
    });
    expect(requests).toEqual([
      {
        ownerId,
        localDay: priorDay,
        version: 1,
        sources: [
          {
            messageId: sourceId,
            sentAt: Date.parse('2026-11-30T18:00:00.000Z'),
            text: 'Ho fatto una passeggiata.',
          },
        ],
      },
    ]);

    expect(
      await correctDiaryEntry(db, {
        ownerId,
        sourceMessageId: sourceId,
        commandId: 'scheduled-correction',
        text: 'Ho fatto una lunga passeggiata.',
        at: now,
      }),
    ).toBe('corrected');
    await worker.scheduled!({} as never, env);

    expect(await versions(priorDay)).toEqual({ input_version: 2, final_version: 2 });
    expect(await versions(today)).toEqual({ input_version: 1, final_version: 0 });
    expect(await reports.readLatest(ownerId, periodRangeForDay('month', priorDay))).toMatchObject({
      body: { text: expect.stringContaining('Sintesi aggiornata dopo la correzione.') },
      stale: false,
    });
    const revisions = await db
      .prepare(
        'SELECT input_version FROM daily_note_revisions WHERE owner_id=? AND local_day=? ORDER BY input_version',
      )
      .bind(ownerId, priorDay)
      .all<{ input_version: number }>();
    expect(revisions.results.map(({ input_version }) => input_version)).toEqual([1, 2]);
    expect(
      requests.map(({ ownerId: calledOwner, localDay, version }) => ({ calledOwner, localDay, version })),
    ).toEqual([
      { calledOwner: ownerId, localDay: priorDay, version: 1 },
      { calledOwner: ownerId, localDay: priorDay, version: 2 },
    ]);
  });

  it('keeps an authorized captured day dirty when the scheduled provider is exhausted', async () => {
    let acknowledgement = '';
    await Effect.runPromise(
      capture(
        {
          channel: 'telegram',
          id: 'quota-capture',
          userId: ownerId,
          text: 'Ho scritto la nota prima di esaurire il budget.',
          sentAt: Date.parse('2026-11-30T18:00:00.000Z'),
          localDay: priorDay,
        },
        undefined,
        { testUser: ownerId },
        async (text) => {
          acknowledgement = text;
        },
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(db))),
    );

    expect(acknowledgement).toBe('Annotazione salvata.');
    expect(
      await db
        .prepare('SELECT text, receipt FROM diary WHERE channel=? AND message_id=?')
        .bind('telegram', 'quota-capture')
        .first(),
    ).toEqual({ text: 'Ho scritto la nota prima di esaurire il budget.', receipt: 'sent' });
    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 0 });

    let providerCalls = 0;
    const env = {
      DB: db,
      DAILY_SUMMARIZER: {
        async fetch() {
          providerCalls += 1;
          return Response.json({ error: 'budget exhausted' }, { status: 429 });
        },
      },
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
    } as never;

    await worker.scheduled!({} as never, env);

    expect(providerCalls).toBe(1);
    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 0 });
    expect(
      await db
        .prepare('SELECT COUNT(*) AS count FROM daily_note_revisions WHERE owner_id=? AND local_day=?')
        .bind(ownerId, priorDay)
        .first<{ count: number }>(),
    ).toEqual({ count: 0 });
  });

  it('recovers a closed day after provider outage and does not regenerate unchanged input', async () => {
    const sourceId = 'outage-recovery-entry';
    await captureEntry(
      sourceId,
      priorDay,
      Date.parse('2026-11-30T18:00:00.000Z'),
      'Ho fatto una passeggiata durante il collaudo.',
    );

    const statuses: number[] = [];
    const provider = {
      mode: 'unavailable' as 'unavailable' | 'voice-quota' | 'healthy',
      async fetch(request: RequestInfo | URL, init?: RequestInit) {
        const response = await pilotFaultProvider.fetch(new Request(String(request), init), {
          PILOT_FAULT_MODE: provider.mode,
        });
        statuses.push(response.status);
        return response;
      },
    };
    const env = {
      DB: db,
      DAILY_SUMMARIZER: provider,
      TELEGRAM_USER: ownerId,
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
    } as never;

    await worker.scheduled!({} as never, env);

    expect(statuses).toEqual([503]);
    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 0 });
    expect(
      await db
        .prepare('SELECT text, receipt FROM diary WHERE channel=? AND message_id=?')
        .bind('telegram', sourceId)
        .first(),
    ).toEqual({ text: 'Ho fatto una passeggiata durante il collaudo.', receipt: 'sent' });
    expect(
      await createPeriodReportStore(db).readLatest(ownerId, periodRangeForDay('month', priorDay)),
    ).toBeNull();

    provider.mode = 'healthy';
    vi.advanceTimersByTime(5 * 60_000);
    await worker.scheduled!({} as never, env);

    expect(statuses).toEqual([503, 200]);
    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 1 });
    const reports = createPeriodReportStore(db);
    expect(await reports.readLatest(ownerId, periodRangeForDay('month', priorDay))).toMatchObject({
      body: { text: expect.stringContaining('Considerazioni di collaudo.') },
      stale: false,
    });
    await worker.scheduled!({} as never, env);

    expect(statuses).toEqual([503, 200]);
    expect(await versions(priorDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(await reports.readLatest(ownerId, periodRangeForDay('month', priorDay))).toMatchObject({
      body: { text: expect.stringContaining('Considerazioni di collaudo.') },
      stale: false,
    });
    expect(
      await db
        .prepare('SELECT COUNT(*) AS count FROM daily_note_revisions WHERE owner_id=? AND local_day=?')
        .bind(ownerId, priorDay)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
  });

  it.each([429, 503])(
    'pauses every closed day for five minutes after a shared provider %i',
    async (failureStatus) => {
      const olderDay = '2026-11-28';
      const newerDay = '2026-11-29';
      await captureEntry(
        'shared-gate-older',
        olderDay,
        Date.parse('2026-11-28T10:00:00.000Z'),
        'Nota vecchia.',
      );
      await captureEntry(
        'shared-gate-newer',
        newerDay,
        Date.parse('2026-11-29T10:00:00.000Z'),
        'Nota nuova.',
      );
      const calls: Array<{ localDay: string; version: number }> = [];
      let healthy = false;
      const env = {
        DB: db,
        DAILY_SUMMARIZER: {
          async fetch(_input: RequestInfo | URL, init?: RequestInit) {
            const body = JSON.parse(String(init?.body)) as { localDay: string; version: number };
            calls.push({ localDay: body.localDay, version: body.version });
            return healthy
              ? Response.json({ text: `Considerazioni ${body.localDay}.` })
              : Response.json({}, { status: failureStatus });
          },
        },
        BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
      } as never;

      await worker.scheduled!({} as never, env);
      expect(calls.map(({ localDay, version }) => ({ localDay, version }))).toEqual([
        { localDay: olderDay, version: 1 },
      ]);
      expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 0 });
      expect(await versions(newerDay)).toEqual({ input_version: 1, final_version: 0 });
      expect(
        await db
          .prepare(
            'SELECT retry_after FROM daily_note_days WHERE owner_id=? AND local_day IN (?, ?) ORDER BY local_day',
          )
          .bind(ownerId, olderDay, newerDay)
          .all(),
      ).toMatchObject({ results: [{ retry_after: null }, { retry_after: null }] });
      expect(
        await db
          .prepare('SELECT singleton, deadline, lease_token FROM daily_summarizer_gate WHERE singleton=1')
          .first(),
      ).toEqual({ singleton: 1, deadline: now + 5 * 60_000, lease_token: null });

      await worker.scheduled!({} as never, env);
      vi.advanceTimersByTime(4 * 60_000);
      await worker.scheduled!({} as never, env);
      expect(calls.map(({ localDay, version }) => ({ localDay, version }))).toEqual([
        { localDay: olderDay, version: 1 },
      ]);

      await captureEntry(
        'during-shared-pause',
        newerDay,
        Date.parse('2026-11-29T11:00:00.000Z'),
        'Nota aggiunta durante la pausa.',
      );
      expect(await versions(newerDay)).toEqual({ input_version: 2, final_version: 0 });
      expect(
        await db
          .prepare('SELECT text, receipt FROM diary WHERE message_id=?')
          .bind('during-shared-pause')
          .first(),
      ).toEqual({ text: 'Nota aggiunta durante la pausa.', receipt: 'sent' });
      expect(
        await db
          .prepare('SELECT retry_after FROM daily_note_days WHERE owner_id=? AND local_day=?')
          .bind(ownerId, newerDay)
          .first(),
      ).toEqual({ retry_after: null });

      healthy = true;
      vi.advanceTimersByTime(60_000);
      await worker.scheduled!({} as never, env);
      expect(calls.map(({ localDay, version }) => ({ localDay, version }))).toEqual([
        { localDay: olderDay, version: 1 },
        { localDay: olderDay, version: 1 },
      ]);
      expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 1 });
      expect(await versions(newerDay)).toEqual({ input_version: 2, final_version: 0 });

      await worker.scheduled!({} as never, env);
      expect(calls.map(({ localDay, version }) => ({ localDay, version }))).toEqual([
        { localDay: olderDay, version: 1 },
        { localDay: olderDay, version: 1 },
        { localDay: newerDay, version: 2 },
      ]);
      expect(await versions(newerDay)).toEqual({ input_version: 2, final_version: 2 });
      expect(
        await db.prepare('SELECT deadline, lease_token FROM daily_summarizer_gate WHERE singleton=1').first(),
      ).toEqual({ deadline: 0, lease_token: null });
    },
    20_000,
  );

  it('lets overlapping cron invocations contact the shared summarizer only once at a time', async () => {
    const olderDay = '2026-11-28';
    const laterDay = '2026-11-29';
    await captureEntry('overlap-old', olderDay, Date.parse('2026-11-28T10:00:00.000Z'), 'Prima nota.');
    await captureEntry('overlap-new', laterDay, Date.parse('2026-11-29T10:00:00.000Z'), 'Seconda nota.');

    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let sendFirstResponse!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => {
      sendFirstResponse = resolve;
    });
    const calls: string[] = [];
    const env = {
      DB: db,
      DAILY_SUMMARIZER: {
        async fetch(_input: RequestInfo | URL, init?: RequestInit) {
          const { localDay } = JSON.parse(String(init?.body)) as { localDay: string };
          calls.push(localDay);
          if (localDay === olderDay) {
            markEntered();
            return firstResponse;
          }
          return Response.json({ text: 'Considerazioni sulla seconda giornata.' });
        },
      },
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
    } as never;

    const first = worker.scheduled!({} as never, env);
    try {
      await Promise.race([
        entered,
        first.then(() => {
          throw new Error('The cron finished without starting its summarizer request');
        }),
      ]);
      await worker.scheduled!({} as never, env);
      expect(calls).toEqual([olderDay]);
      expect(await versions(laterDay)).toEqual({ input_version: 1, final_version: 0 });
    } finally {
      sendFirstResponse(Response.json({ text: 'Considerazioni sulla prima giornata.' }));
      await first;
    }

    await worker.scheduled!({} as never, env);
    expect(calls).toEqual([olderDay, laterDay]);
    expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(await versions(laterDay)).toEqual({ input_version: 1, final_version: 1 });
  });

  it('defers invalid output per version so a later closed day finalizes before the older retry', async () => {
    const olderDay = '2026-11-28';
    const laterDay = '2026-11-29';
    await captureEntry(
      'dirty-older-day',
      olderDay,
      Date.parse('2026-11-28T18:00:00.000Z'),
      'Nota del giorno vecchio.',
    );
    await captureEntry(
      'later-closed-day',
      laterDay,
      Date.parse('2026-11-29T10:00:00.000Z'),
      'Nota del giorno seguente.',
    );

    const calls: Array<{ localDay: string; version: number }> = [];
    let olderAttempts = 0;
    const env = {
      DB: db,
      DAILY_SUMMARIZER: {
        async fetch(_input: RequestInfo | URL, init?: RequestInit) {
          const body = JSON.parse(String(init?.body)) as { localDay: string; version: number };
          calls.push({ localDay: body.localDay, version: body.version });
          if (body.localDay === olderDay && olderAttempts++ === 0) return Response.json({ text: '   ' });
          return Response.json({
            text: body.localDay === olderDay ? 'Sintesi recuperata.' : 'Sintesi giorno seguente.',
          });
        },
      },
      BUDDY_DIARY_TIME_ZONE: 'Europe/Rome',
    } as never;

    await worker.scheduled!({} as never, env);
    expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 0 });
    expect(
      await db
        .prepare('SELECT retry_after FROM daily_note_days WHERE owner_id=? AND local_day=?')
        .bind(ownerId, olderDay)
        .first(),
    ).toEqual({ retry_after: now + 5 * 60_000 });
    expect(
      await createPeriodReportStore(db).readLatest(ownerId, periodRangeForDay('month', olderDay)),
    ).toBeNull();

    vi.advanceTimersByTime(60_000);
    await worker.scheduled!({} as never, env);
    expect(await versions(laterDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 0 });
    expect(
      await createPeriodReportStore(db).readLatest(ownerId, periodRangeForDay('month', olderDay)),
    ).toBeNull();

    vi.advanceTimersByTime(4 * 60_000);
    await worker.scheduled!({} as never, env);
    expect(await versions(olderDay)).toEqual({ input_version: 1, final_version: 1 });
    expect(
      await createPeriodReportStore(db).readLatest(ownerId, periodRangeForDay('month', olderDay)),
    ).toMatchObject({
      body: { text: expect.stringMatching(/Sintesi recuperata\.[\s\S]*Sintesi giorno seguente\./u) },
      stale: false,
    });
    expect(calls).toEqual([
      { localDay: olderDay, version: 1 },
      { localDay: laterDay, version: 1 },
      { localDay: olderDay, version: 1 },
    ]);
    expect(olderAttempts).toBe(2);
  });
});
