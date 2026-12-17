import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { handleReminderCommand } from '../../src/reminder/command.ts';
import { dispatchReminders } from '../../src/reminder/dispatch.ts';
import {
  createReminderStore,
  type ReminderSettingsInput,
  type ReminderStore,
} from '../../src/reminder/store.ts';
import type { ReminderOccurrence } from '../../src/reminder/policy.ts';
import worker from '../../src/worker.ts';

const owner = 'reminder-integration-owner';
const policy = { owner, timeZone: 'Europe/Rome', weekdays: [0, 1, 2, 3, 4, 5, 6], slots: ['09:00'] };
const occurrence: ReminderOccurrence = {
  id: `${owner}:2026-11-30:09:00`,
  owner,
  localDate: '2026-11-30',
  slot: '09:00',
  instant: '2026-11-30T08:00:00.000Z',
};

describe('reminder store and dispatcher with Miniflare D1', () => {
  let mf: Miniflare;
  let store: ReminderStore;

  beforeEach(async () => {
    const fixture = await createD1TestDatabase('reminder-integration');
    mf = fixture.miniflare;
    const db = fixture.db;
    await applyD1Migrations(db, ['0005_reminders.sql']);
    store = createReminderStore(db);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await mf.dispose();
  });

  async function configure(settings: ReminderSettingsInput = { policy, paused: false }): Promise<void> {
    expect(await store.write(owner, null, settings, 'initial-config')).toBe('written');
  }

  it('decodes the legacy single snooze and rejects malformed persisted settings and claims', async () => {
    const db = await mf.getD1Database('DB');
    const legacy = { occurrence, dueAt: '2026-11-30T08:25:00.000Z', generation: 2 };
    await db
      .prepare('INSERT INTO reminder_settings VALUES (?, 1, ?)')
      .bind(owner, JSON.stringify({ policy, paused: false, deferred: legacy }))
      .run();
    expect(await store.read(owner)).toEqual({
      version: 1,
      settings: { policy, paused: false, deferreds: [legacy] },
    });

    await db
      .prepare("INSERT INTO reminder_claims VALUES (?, ?, 1, ?, ?, 'sent', ?)")
      .bind(
        owner,
        occurrence.id,
        JSON.stringify({ ...occurrence, slot: '25:00' }),
        occurrence.instant,
        occurrence.instant,
      )
      .run();
    expect(await store.lastSent(owner)).toBeNull();
    expect(await store.hasClaim(owner, occurrence.id, 1)).toBe(true);

    await db
      .prepare('UPDATE reminder_settings SET settings_json=? WHERE owner_id=?')
      .bind(JSON.stringify({ policy: { ...policy, weekdays: ['Monday'] }, paused: false }), owner)
      .run();
    expect(await store.read(owner)).toBeNull();
  });

  it('allows at most one concurrent send for the same occurrence', async () => {
    await configure();
    let sends = 0;
    const send = async () => {
      sends += 1;
    };
    await Promise.all([
      dispatchReminders({ store, ownerId: owner, now: new Date('2026-11-30T08:00:00.000Z'), send }),
      dispatchReminders({ store, ownerId: owner, now: new Date('2026-11-30T08:00:00.000Z'), send }),
    ]);
    expect(sends).toBe(1);
    expect(await store.hasClaim(owner, occurrence.id, 1)).toBe(true);
  });

  it('does not send if settings version changes to paused after read and before claim', async () => {
    await configure();
    const base = store;
    const interleaved: ReminderStore = {
      ...base,
      async claim(...args) {
        const current = await base.read(owner);
        expect(current).not.toBeNull();
        expect(
          await base.write(
            owner,
            current!.version,
            { ...current!.settings, paused: true },
            'pause-before-claim',
          ),
        ).toBe('written');
        return base.claim(...args);
      },
    };
    let sends = 0;
    await dispatchReminders({
      store: interleaved,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async () => {
        sends += 1;
      },
    });
    expect(sends).toBe(0);
    expect(await base.hasClaim(owner, occurrence.id, 1)).toBe(false);
  });

  it('deduplicates both instants of a repeated local fall-back minute', async () => {
    await store.write(
      owner,
      null,
      { policy: { ...policy, weekdays: [0], slots: ['02:30'] }, paused: false },
      'dst-config',
    );
    let sends = 0;
    const send = async () => {
      sends += 1;
    };
    await dispatchReminders({ store, ownerId: owner, now: new Date('2026-10-25T00:30:00.000Z'), send });
    await dispatchReminders({ store, ownerId: owner, now: new Date('2026-10-25T01:30:00.000Z'), send });
    expect(sends).toBe(1);
    expect(await store.hasClaim(owner, `${owner}:2026-10-25:02:30`, 1)).toBe(true);
  });

  it('persists an unknown send outcome and never retries it', async () => {
    await configure();
    let attempts = 0;
    const failAfterRemoteAccept = async () => {
      attempts += 1;
      throw new Error('response lost after send');
    };
    const now = new Date('2026-11-30T08:00:00.000Z');
    await dispatchReminders({ store, ownerId: owner, now, send: failAfterRemoteAccept });
    await dispatchReminders({
      store,
      ownerId: owner,
      now,
      send: async () => {
        attempts += 1;
      },
    });
    expect(attempts).toBe(1);
    const db = await mf.getD1Database('DB');
    const row = await db
      .prepare('SELECT outcome FROM reminder_claims WHERE owner_id=? AND occurrence_id=? AND generation=1')
      .bind(owner, occurrence.id)
      .first<{ outcome: string }>();
    expect(row?.outcome).toBe('unknown');
  });

  it('honors today override and skips a recurring slot missed by one minute', async () => {
    await configure({ policy, paused: false, todayOverride: { localDate: '2026-11-29', slots: ['08:15'] } });
    const sent: string[] = [];
    const send = async (item: ReminderOccurrence) => {
      sent.push(item.id);
    };
    await dispatchReminders({ store, ownerId: owner, now: new Date('2026-11-29T07:15:00.000Z'), send });
    await dispatchReminders({ store, ownerId: owner, now: new Date('2026-11-30T08:01:00.000Z'), send });
    expect(sent).toEqual([`${owner}:2026-11-29:08:15`]);
    expect(await store.hasClaim(owner, occurrence.id, 1)).toBe(false);
  });

  it('creates a new snooze generation after delivery and replays the command without reapplying it', async () => {
    await configure();
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async () => undefined,
    });
    const command = {
      store,
      ownerId: owner,
      commandId: 'snooze-command-1',
      sentAt: Date.parse('2026-11-30T08:05:00.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: 'rimanda 20',
    };
    expect(await handleReminderCommand(command)).toContain('tra 20 minuti');
    const afterFirst = await store.read(owner);
    expect(afterFirst?.settings.deferreds?.[0]?.generation).toBe(2);
    expect(afterFirst?.settings.deferreds?.[0]?.dueAt).toBe('2026-11-30T08:25:00.000Z');
    expect(await handleReminderCommand(command)).toContain('tra 20 minuti');
    const afterReplay = await store.read(owner);
    expect(afterReplay?.version).toBe(afterFirst?.version);
    expect(afterReplay?.settings.deferreds).toEqual(afterFirst?.settings.deferreds);
  });

  it('replaces a pending snooze for the same delivered occurrence', async () => {
    await configure();
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async () => undefined,
    });
    for (const [commandId, sentAt, args] of [
      ['snooze-again-1', '2026-11-30T08:05:00.000Z', 'rimanda 20'],
      ['snooze-again-2', '2026-11-30T08:06:00.000Z', 'rimanda 30'],
    ] as const) {
      await handleReminderCommand({
        store,
        ownerId: owner,
        commandId,
        sentAt: Date.parse(sentAt),
        defaultTimeZone: 'Europe/Rome',
        args,
      });
    }
    const deferreds = (await store.read(owner))?.settings.deferreds;
    expect(deferreds).toHaveLength(1);
    expect(deferreds?.[0]).toMatchObject({
      occurrence: { id: occurrence.id },
      generation: 3,
      dueAt: '2026-11-30T08:36:00.000Z',
    });
  });

  it('previews stored overrides and future snoozes in chronological order', async () => {
    await configure({
      policy: { ...policy, slots: ['09:00', '10:00'] },
      paused: false,
      todayOverride: { localDate: '2026-11-30', slots: ['09:30'] },
      deferreds: [
        {
          occurrence,
          dueAt: '2026-11-30T08:10:00.000Z',
          generation: 2,
        },
      ],
    });
    vi.useFakeTimers({ now: new Date('2026-11-30T08:00:00.000Z') });
    const preview = await handleReminderCommand({
      store,
      ownerId: owner,
      commandId: 'effective-preview',
      sentAt: Date.parse('2026-11-30T08:00:00.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: 'anteprima',
    });
    expect(preview).toContain(
      'Prossimi: 2026-11-30 09:10 (rimandato); 2026-11-30 09:30 (CET); 2026-12-01 09:00 (CET)',
    );
  });

  it('snoozes two delivered occurrences independently and dispatches neither after a late restart or today removal', async () => {
    await store.write(
      owner,
      null,
      { policy: { ...policy, slots: ['09:00', '10:00'] }, paused: false },
      'two-slot-config',
    );
    const sent: string[] = [];
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async (item) => {
        sent.push(item.id);
      },
    });
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T09:00:00.000Z'),
      send: async (item) => {
        sent.push(item.id);
      },
    });
    const firstId = `${owner}:2026-11-30:09:00`;
    const secondId = `${owner}:2026-11-30:10:00`;
    expect(sent).toEqual([firstId, secondId]);

    await handleReminderCommand({
      store,
      ownerId: owner,
      commandId: 'snooze-first',
      sentAt: Date.parse('2026-11-30T08:15:01.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: `rimanda 5 ${firstId}`,
    });
    await handleReminderCommand({
      store,
      ownerId: owner,
      commandId: 'snooze-second',
      sentAt: Date.parse('2026-11-30T08:16:00.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: `rimanda 5 ${secondId}`,
    });
    const afterSnoozes = await store.read(owner);
    expect(afterSnoozes?.settings.deferreds).toEqual([
      { occurrence: { ...occurrence, id: firstId }, dueAt: '2026-11-30T08:21:00.000Z', generation: 2 },
      {
        occurrence: { ...occurrence, id: secondId, slot: '10:00', instant: '2026-11-30T09:00:00.000Z' },
        dueAt: '2026-11-30T08:21:00.000Z',
        generation: 2,
      },
    ]);

    let deferredSends = 0;
    // A restart one minute late must not catch up either deferred occurrence.
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T08:22:00.000Z'),
      send: async () => {
        deferredSends += 1;
      },
    });
    expect(deferredSends).toBe(0);
    await handleReminderCommand({
      store,
      ownerId: owner,
      commandId: 'remove-today',
      sentAt: Date.parse('2026-11-30T08:20:30.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: 'oggi rimuovi',
    });
    await dispatchReminders({
      store,
      ownerId: owner,
      now: new Date('2026-11-30T08:21:00.000Z'),
      send: async () => {
        deferredSends += 1;
      },
    });
    expect(deferredSends).toBe(0);
    expect(await store.hasClaim(owner, firstId, 2)).toBe(false);
    expect(await store.hasClaim(owner, secondId, 2)).toBe(false);
  });

  it('uses the exported scheduled handler to send once to the paired Telegram owner', async () => {
    const db = await mf.getD1Database('DB');
    const ownerId = '271828';
    await applyD1Migrations(db, [
      '0001_diary.sql',
      '0002_diary_local_day.sql',
      '0006_daily_notes.sql',
      '0017_daily_note_retry.sql',
      '0020_daily_note_facts.sql',
      '0021_diary_intents.sql',
    ]);
    await db
      .prepare('INSERT INTO test_owners (channel, user_id) VALUES (?, ?)')
      .bind('telegram', ownerId)
      .run();
    const telegramStore = createReminderStore(db);
    await telegramStore.write(
      ownerId,
      null,
      {
        policy: { owner: ownerId, timeZone: 'Europe/Rome', weekdays: [1], slots: ['09:00'] },
        paused: false,
      },
      'scheduled-config',
    );
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      requests.push({ url, body });
      if (url.endsWith('/getMe'))
        return Response.json({
          ok: true,
          result: { id: 12345, is_bot: true, first_name: 'Test bot', username: 'test_bot' },
        });
      if (url.endsWith('/sendMessage'))
        return Response.json({
          ok: true,
          result: {
            message_id: 17,
            date: 1796025600,
            chat: { id: ownerId, type: 'private' },
            text: body.text,
          },
        });
      throw new Error(`Unexpected Telegram API request: ${url}`);
    };
    vi.useFakeTimers({ now: new Date('2026-11-30T08:00:00.000Z') });
    try {
      const env = {
        DB: db,
        TELEGRAM_BOT_TOKEN: '12345:fake-token',
        TELEGRAM_WEBHOOK_SECRET: 'test-secret',
        TELEGRAM_API_URL: 'https://telegram.test',
      } as never;
      await worker.scheduled!({} as never, env);
      await worker.scheduled!({} as never, env);
    } finally {
      globalThis.fetch = previousFetch;
    }
    const sends = requests.filter((request) => request.url.endsWith('/sendMessage'));
    expect(sends).toHaveLength(1);
    expect(sends[0]?.body).toMatchObject({
      chat_id: ownerId,
      text: `Promemoria del diario. Scrivi una nota o manda un vocale. Per rinviarlo usa questo comando.\n\n/promemoria rimanda 20 ${ownerId}:2026-11-30:09:00`,
    });
    expect(await telegramStore.hasClaim(ownerId, `${ownerId}:2026-11-30:09:00`, 1)).toBe(true);
  });
});
