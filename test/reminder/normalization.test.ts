import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';
import { handleReminderCommand } from '../../src/reminder/command.ts';
import { dispatchReminders } from '../../src/reminder/dispatch.ts';
import { readReminderRecovery, reconcileReminderRecovery } from '../../src/reminder/restore.ts';
import { createReminderStore, type ReminderStore } from '../../src/reminder/store.ts';

const owner = 'normalization-owner';
const policy = { owner, timeZone: 'UTC', weekdays: [1], slots: ['09:00'] };
const occurrence = {
  owner,
  id: `${owner}:2026-11-30:09:00`,
  localDate: '2026-11-30',
  slot: '09:00',
  instant: '2026-11-30T09:00:00.000Z',
};
const deferred = { occurrence, dueAt: '2026-11-30T09:25:00.000Z', generation: 2 };
const legacy = { policy, paused: false, deferred };

describe('canonical reminder settings boundaries', () => {
  let mf: Miniflare;
  let db: D1Database;
  let store: ReminderStore;
  beforeEach(async () => {
    const fixture = await createD1TestDatabase('reminder-normalization');
    mf = fixture.miniflare;
    db = fixture.db;
    await applyD1Migrations(db, ['0005_reminders.sql']);
    store = createReminderStore(db);
  });
  afterEach(async () => {
    await mf.dispose();
  });

  it('writes legacy input canonically and dispatches its snooze at most once', async () => {
    expect(await store.write(owner, null, legacy, 'configure')).toBe('written');
    const row = await db
      .prepare('SELECT settings_json FROM reminder_settings WHERE owner_id=?')
      .bind(owner)
      .first<{ settings_json: string }>();
    expect(JSON.parse(row!.settings_json)).toEqual({ policy, paused: false, deferreds: [deferred] });
    const send = vi.fn(async () => undefined);
    for (let i = 0; i < 2; i++)
      await dispatchReminders({ store, ownerId: owner, now: new Date(deferred.dueAt), send });
    expect(send).toHaveBeenCalledExactlyOnceWith(occurrence);
    expect(await store.write(owner, null, legacy, 'configure')).toBe('replay');
  });

  it('merges mixed legacy state without duplicating the same generation and commands save only canonical state', async () => {
    await db
      .prepare('INSERT INTO reminder_settings VALUES (?,1,?)')
      .bind(owner, JSON.stringify({ ...legacy, deferreds: [deferred] }))
      .run();
    expect((await store.read(owner))?.settings).toEqual({ policy, paused: false, deferreds: [deferred] });
    await handleReminderCommand({
      store,
      ownerId: owner,
      commandId: 'pause',
      sentAt: Date.parse(occurrence.instant),
      defaultTimeZone: 'UTC',
      args: 'pausa',
    });
    const row = await db
      .prepare('SELECT settings_json FROM reminder_settings WHERE owner_id=?')
      .bind(owner)
      .first<{ settings_json: string }>();
    expect(JSON.parse(row!.settings_json)).toEqual({ policy, paused: true, deferreds: [deferred] });
  });

  it.each([
    null,
    'bad',
    {},
    { ...deferred, generation: 0 },
    { ...deferred, occurrence: { ...occurrence, owner: 'foreign' } },
  ])('rejects malformed or foreign legacy singleton %j', async (value) => {
    await db
      .prepare('INSERT INTO reminder_settings VALUES (?,1,?)')
      .bind(owner, JSON.stringify({ ...legacy, deferred: value }))
      .run();
    expect(await store.read(owner)).toBeNull();
    const snapshot = {
      settings: { version: 1, json: JSON.stringify({ ...legacy, deferred: value }) },
      mutations: [{ commandId: 'configure', version: 1 }],
      claims: [],
    };
    const untouched = { prepare: vi.fn(), batch: vi.fn() };
    expect(await reconcileReminderRecovery(untouched, owner, snapshot)).toBe('conflict');
    expect(untouched.prepare).not.toHaveBeenCalled();
  });

  it.each([
    { ...deferred, dueAt: '2026-11-30T09:25:00Z' },
    { ...deferred, occurrence: { ...occurrence, instant: '2026-11-30T09:00:00Z' } },
  ])('rejects invalid UTC legacy values before deduplicating the same generation', async (singleton) => {
    const snapshot = {
      settings: {
        version: 1,
        json: JSON.stringify({ ...legacy, deferred: singleton, deferreds: [deferred] }),
      },
      mutations: [{ commandId: 'configure', version: 1 }],
      claims: [],
    };
    const untouched = { prepare: vi.fn(), batch: vi.fn() };
    expect(await reconcileReminderRecovery(untouched, owner, snapshot)).toBe('conflict');
    expect(untouched.prepare).not.toHaveBeenCalled();
  });

  it('restores legacy settings canonically and accepts an equivalent canonical snapshot at the same version', async () => {
    const snapshot = {
      settings: { version: 1, json: JSON.stringify(legacy) },
      mutations: [{ commandId: 'configure', version: 1 }],
      claims: [],
    };
    expect(await reconcileReminderRecovery(db, owner, snapshot)).toBe('applied');
    const canonical = { policy, paused: false, deferreds: [deferred] };
    expect((await store.read(owner))?.settings).toEqual(canonical);
    expect(JSON.parse((await readReminderRecovery(db, owner)).settings!.json)).toEqual(canonical);
    expect(await reconcileReminderRecovery(db, owner, snapshot)).toBe('already-current');
    expect(
      await reconcileReminderRecovery(db, owner, {
        ...snapshot,
        settings: { version: 1, json: JSON.stringify(canonical) },
      }),
    ).toBe('already-current');
  });

  it('keeps the raw legacy target bytes in the recovery fence when updating to a newer version', async () => {
    await db
      .prepare('INSERT INTO reminder_settings VALUES (?,1,?)')
      .bind(owner, JSON.stringify(legacy))
      .run();
    await db.prepare('INSERT INTO reminder_mutations VALUES (?,?,1)').bind(owner, 'configure').run();
    const snapshot = {
      settings: { version: 2, json: JSON.stringify({ ...legacy, paused: true }) },
      mutations: [
        { commandId: 'configure', version: 1 },
        { commandId: 'pause', version: 2 },
      ],
      claims: [],
    };
    expect(await reconcileReminderRecovery(db, owner, snapshot)).toBe('applied');
    expect(await store.read(owner)).toEqual({
      version: 2,
      settings: { policy, paused: true, deferreds: [deferred] },
    });
  });
});
