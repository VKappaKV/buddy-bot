import { access, copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { capture, cloudflareDiary } from '../src/diary/capture.ts';
import { createGoal, deleteGoal } from '../src/goal/model.ts';
import { createGoalStore } from '../src/goal/store.ts';
import { readGoalTombstones, reconcileGoalTombstones } from '../src/goal/restore.ts';
import { dispatchReminders } from '../src/reminder/dispatch.ts';
import { handleReminderCommand } from '../src/reminder/command.ts';
import { readReminderRecovery, reconcileReminderRecovery } from '../src/reminder/restore.ts';
import { createReminderStore } from '../src/reminder/store.ts';
import {
  createIntegrationGrantStore,
  importIntegrationGrantKey,
  invalidateRestoredIntegrations,
} from '../src/integration/grant-store.ts';
import { createLaunchTokenStore, hashLaunchToken } from '../src/integration/launch.ts';
import { createTaskStore } from '../src/task/store.ts';
import { createDiaryIntentStore } from '../src/diary/intent.ts';
import { createDailyNoteStore } from '../src/daily/note/store.ts';
import { dispatchDiaryBriefing } from '../src/diary/briefing.ts';
import { applyD1Migrations, createD1TestMiniflare } from './d1-fixture.ts';

const databaseId = 'synthetic-restore-rehearsal';
const owner = 'synthetic-owner-restore-rehearsal';
function isolatedD1(database: string, persist: string): Miniflare {
  return createD1TestMiniflare(database, { d1Persist: persist });
}

async function applyMigrations(db: Awaited<ReturnType<Miniflare['getD1Database']>>) {
  await applyD1Migrations(db);
}

async function findDatabaseFile(directory: string): Promise<string> {
  const found: string[] = [];
  async function visit(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) found.push(child);
    }
  }
  await visit(directory);
  const file = found.find((path) => path.endsWith('.sqlite') && !path.endsWith('metadata.sqlite'));
  if (file) return file;
  throw new Error(`No D1 SQLite database artifact found under ${directory}`);
}

async function copyDatabaseArtifact(sourceFile: string, targetFile: string): Promise<void> {
  await copyFile(sourceFile, targetFile);
  try {
    await access(`${sourceFile}-wal`);
    await copyFile(`${sourceFile}-wal`, `${targetFile}-wal`);
  } catch {
    // The main SQLite file is complete when the WAL has already been checkpointed.
  }
}

async function backupDatabase(sourcePath: string, backupPath: string): Promise<string> {
  const sourceFile = await findDatabaseFile(sourcePath);
  await mkdir(backupPath);
  const backupFile = join(backupPath, sourceFile.split(/[\\/]/).at(-1)!);
  await copyDatabaseArtifact(sourceFile, backupFile);
  return backupFile;
}

async function restoreDatabase(database: string, backupFile: string, targetPath: string): Promise<Miniflare> {
  const emptyTarget = isolatedD1(database, targetPath);
  try {
    const emptyDb = await emptyTarget.getD1Database('DB');
    await emptyDb.prepare('SELECT 1').first();
  } finally {
    await emptyTarget.dispose();
  }
  const targetFile = await findDatabaseFile(targetPath);
  await copyDatabaseArtifact(backupFile, targetFile);
  return isolatedD1(database, targetPath);
}

it('rejects malformed or foreign reminder recovery data before accessing D1', async () => {
  const db = { prepare: vi.fn(), batch: vi.fn() };
  const foreignSnapshot = {
    settings: {
      version: 1,
      json: JSON.stringify({
        policy: { owner: 'other-owner', timeZone: 'Europe/Rome', weekdays: [1], slots: ['09:00'] },
        paused: false,
      }),
    },
    mutations: [{ commandId: 'original-configuration', version: 1 }],
    claims: [],
  };
  const malformedSnapshot = { settings: null, mutations: [], claims: [{ invalid: true }] };

  for (const snapshot of [malformedSnapshot, foreignSnapshot]) {
    await expect(reconcileReminderRecovery(db, owner, snapshot)).resolves.toBe('conflict');
  }
  expect(db.prepare).not.toHaveBeenCalled();
  expect(db.batch).not.toHaveBeenCalled();
});

describe('isolated D1 backup and restore rehearsal', () => {
  let source: Miniflare | undefined;
  let emptyTarget: Miniflare | undefined;
  let restored: Miniflare | undefined;
  let scratch: string | undefined;

  afterEach(async () => {
    const instances = [source, emptyTarget, restored];
    const directory = scratch;
    source = undefined;
    emptyTarget = undefined;
    restored = undefined;
    scratch = undefined;
    await Promise.all(instances.map((instance) => instance?.dispose()));
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('reconciles a later live goal deletion onto an older SQLite restore while retaining diary and reminder evidence', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-d1-restore-'));
    const sourcePath = join(scratch, 'source');
    const backupPath = join(scratch, 'backup');
    const targetPath = join(scratch, 'target');

    source = isolatedD1(databaseId, sourcePath);
    const sourceDb = await source.getD1Database('DB');
    await applyMigrations(sourceDb);

    const key = await importIntegrationGrantKey('AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE');
    if (!key) throw new Error('Synthetic integration key was invalid');
    const grants = createIntegrationGrantStore(sourceDb, key);
    for (const [provider, account] of [
      ['github', 'synthetic-gh'],
      ['linear', 'synthetic-linear'],
    ] as const) {
      expect(
        await grants.saveAuthorization({
          ownerId: owner,
          provider,
          accountId: account,
          accountName: `${account}-account`,
          credentials: {
            accessToken: `synthetic-${provider}-access`,
            refreshToken: `synthetic-${provider}-refresh`,
            expiresAt: 1_900_000_000_000,
          },
          expectedRevision: 0,
          now: 1_800_000_000_000,
        }),
      ).toBe('saved');
    }
    const otherOwner = 'synthetic-other-owner-restore-rehearsal';
    expect(
      await grants.saveAuthorization({
        ownerId: otherOwner,
        provider: 'github',
        accountId: 'foreign-gh',
        accountName: 'foreign-account',
        credentials: {
          accessToken: 'synthetic-foreign-access',
          refreshToken: 'synthetic-foreign-refresh',
          expiresAt: null,
        },
        expectedRevision: 0,
        now: 1_800_000_000_000,
      }),
    ).toBe('saved');
    const launchTokens = createLaunchTokenStore(sourceDb);
    const ownerLaunch = 'synthetic-owner-launch';
    const foreignLaunch = 'synthetic-foreign-launch';
    await launchTokens.issue(
      owner,
      'github',
      await hashLaunchToken(ownerLaunch),
      1_900_000_000,
      1_800_000_000,
    );
    await launchTokens.issue(
      otherOwner,
      'linear',
      await hashLaunchToken(foreignLaunch),
      1_900_000_000,
      1_800_000_000,
    );
    await sourceDb
      .prepare(
        'INSERT INTO integration_browser_handoffs (handoff_hash,confirmation_hash,owner_id,provider,connection_revision,expires_at) VALUES (?,?,?,?,?,?)',
      )
      .bind(
        'synthetic-owner-handoff-hash',
        'synthetic-owner-confirmation-hash',
        owner,
        'github',
        1,
        1_900_000_000_000,
      )
      .run();
    await sourceDb
      .prepare(
        'INSERT INTO integration_browser_handoffs (handoff_hash,confirmation_hash,owner_id,provider,connection_revision,expires_at) VALUES (?,?,?,?,?,?)',
      )
      .bind(
        'synthetic-foreign-handoff-hash',
        'synthetic-foreign-confirmation-hash',
        otherOwner,
        'linear',
        1,
        1_900_000_000_000,
      )
      .run();
    await sourceDb
      .prepare(
        'INSERT INTO integration_authorization_sessions (state_hash,browser_hash,owner_id,provider,connection_revision,expires_at) VALUES (?,?,?,?,?,?)',
      )
      .bind(
        'synthetic-owner-state-hash',
        'synthetic-owner-browser-hash',
        owner,
        'github',
        1,
        1_900_000_000_000,
      )
      .run();
    await sourceDb
      .prepare(
        'INSERT INTO integration_authorization_sessions (state_hash,browser_hash,owner_id,provider,connection_revision,expires_at) VALUES (?,?,?,?,?,?)',
      )
      .bind(
        'synthetic-foreign-state-hash',
        'synthetic-foreign-browser-hash',
        otherOwner,
        'linear',
        1,
        1_900_000_000_000,
      )
      .run();

    await Effect.runPromise(
      capture(
        {
          channel: 'telegram',
          id: 'synthetic-diary-1',
          userId: owner,
          text: 'Nota sintetica per la prova di ripristino.',
          sentAt: Date.parse('2026-11-30T08:30:00.000Z'),
          localDay: '2026-11-30',
        },
        undefined,
        { testUser: owner },
        async () => undefined,
        async () => '',
      ).pipe(Effect.provide(cloudflareDiary(sourceDb))),
    );

    const goalStore = createGoalStore(sourceDb);
    const created = createGoal({
      id: 'synthetic-goal-1',
      ownerId: owner,
      actorId: owner,
      title: 'Obiettivo sintetico',
      criterion: 'Conservare la cronologia',
      window: { cadence: 'weekly', label: 'Settimana 49', startDay: '2026-11-30', endDay: '2026-12-06' },
      progress: { kind: 'qualitative', note: 'Avviato' },
      at: '2026-11-30T08:40:00.000Z',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('Synthetic goal fixture was invalid');
    expect(await goalStore.create(owner, created.goal, 'synthetic-goal-create')).toMatchObject({
      status: 'written',
    });
    const reminders = createReminderStore(sourceDb);
    const reminderPolicy = {
      owner,
      timeZone: 'Europe/Rome',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      slots: ['09:00'],
    };
    expect(
      await reminders.write(
        owner,
        null,
        { policy: reminderPolicy, paused: false },
        'synthetic-reminder-config',
      ),
    ).toBe('written');
    const firstSends: string[] = [];
    await dispatchReminders({
      store: reminders,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async (occurrence) => {
        firstSends.push(occurrence.id);
      },
    });
    expect(firstSends).toEqual([`${owner}:2026-11-30:09:00`]);
    expect(await reminders.hasClaim(owner, `${owner}:2026-11-30:09:00`, 1)).toBe(true);

    // A later cron minute on the same day must not catch up the already missed slot.
    await dispatchReminders({
      store: reminders,
      ownerId: owner,
      now: new Date('2026-11-30T08:01:00.000Z'),
      send: async (occurrence) => {
        firstSends.push(occurrence.id);
      },
    });
    expect(firstSends).toHaveLength(1);
    const reminderSettings = await reminders.read(owner);
    expect(reminderSettings).not.toBeNull();
    if (!reminderSettings) throw new Error('Synthetic reminder settings were not persisted');
    expect(
      await reminders.write(
        owner,
        reminderSettings.version,
        {
          ...reminderSettings.settings,
          deferreds: [
            {
              occurrence: {
                id: `${owner}:2026-11-30:08:55`,
                owner,
                localDate: '2026-11-30',
                slot: '08:55',
                instant: '2026-11-30T07:55:00.000Z',
              },
              dueAt: '2026-11-30T08:02:00.000Z',
              generation: 2,
            },
          ],
        },
        'synthetic-reminder-deferred',
      ),
    ).toBe('written');

    expect(
      await grants.claimLinearRefresh(
        owner,
        1,
        'synthetic-linear-refresh-lease',
        1_800_000_002_000,
        60_000,
        10_000,
      ),
    ).toBe('claimed');

    // Back up the actual Miniflare SQLite database and WAL before the later live deletion.
    const backupFile = await backupDatabase(sourcePath, backupPath);

    const deleted = deleteGoal(created.goal, owner, '2026-11-30T08:41:00.000Z');
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) throw new Error('Synthetic goal tombstone fixture was invalid');
    expect(
      await goalStore.update(owner, created.goal.id, 1, deleted.goal, 'synthetic-goal-delete'),
    ).toMatchObject({
      status: 'written',
      revision: 2,
    });
    expect(await grants.disconnect(owner, 'github', 1, 1_800_000_001_000)).toBe(true);
    expect(await grants.disconnect(owner, 'linear', 1, 1_800_000_001_000)).toBe(true);
    await sourceDb
      .prepare(
        'INSERT INTO goals (owner_id, goal_id, revision, goal_json, updated_at, create_command_id) VALUES (?, ?, 1, ?, ?, ?)',
      )
      .bind(
        owner,
        'synthetic-invalid-deleted-scalar',
        '{"id":"synthetic-invalid-deleted-scalar","ownerId":"synthetic-owner-restore-rehearsal","status":"deleted","deletedAt":123}',
        '2026-11-30T08:42:00.000Z',
        'synthetic-invalid-deleted-scalar-create',
      )
      .run();
    expect(await readGoalTombstones(sourceDb, owner)).toEqual({
      records: [{ goalId: created.goal.id, ownerId: owner, deletedAt: '2026-11-30T08:41:00.000Z' }],
      incomplete: true,
    });
    await sourceDb
      .prepare('DELETE FROM goals WHERE owner_id=? AND goal_id=?')
      .bind(owner, 'synthetic-invalid-deleted-scalar')
      .run();
    const tombstones = await readGoalTombstones(sourceDb, owner);
    expect(tombstones).toEqual({
      records: [{ goalId: created.goal.id, ownerId: owner, deletedAt: '2026-11-30T08:41:00.000Z' }],
      incomplete: false,
    });
    await source.dispose();
    source = undefined;

    restored = await restoreDatabase(databaseId, backupFile, targetPath);
    const restoredDb = await restored.getD1Database('DB');
    const restoredReminders = createReminderStore(restoredDb);

    const restoredGrants = createIntegrationGrantStore(restoredDb, key);
    const restoredLaunchTokens = createLaunchTokenStore(restoredDb);
    expect(await restoredGrants.readGrant(owner, 'github')).toMatchObject({
      status: 'connected',
      revision: 1,
      credentials: { accessToken: 'synthetic-github-access' },
    });
    expect(await restoredGrants.readGrant(owner, 'linear')).toMatchObject({
      status: 'connected',
      revision: 1,
      credentials: { refreshToken: 'synthetic-linear-refresh' },
    });
    const linearBefore = await restoredDb
      .prepare(
        'SELECT refresh_started_at,refresh_lease_token,refresh_lease_expires_at FROM integration_connections WHERE owner_id=? AND provider=?',
      )
      .bind(owner, 'linear')
      .first<Record<string, unknown>>();
    expect(linearBefore).toMatchObject({
      refresh_started_at: 1_800_000_002_000,
      refresh_lease_token: 'synthetic-linear-refresh-lease',
      refresh_lease_expires_at: 1_800_000_062_000,
    });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_launch_tokens WHERE owner_id=?')
        .bind(owner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_browser_handoffs WHERE owner_id=?')
        .bind(owner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_authorization_sessions WHERE owner_id=?')
        .bind(owner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
    const invalidateAt = 1_800_000_003_000;
    expect(await invalidateRestoredIntegrations(restoredDb, owner, invalidateAt)).toEqual({
      revoked: 2,
      launchTokens: 1,
      browserHandoffs: 1,
      authorizationSessions: 1,
    });
    expect(await restoredGrants.readGrant(owner, 'github')).toMatchObject({
      status: 'revoked',
      revision: 2,
      credentials: null,
    });
    expect(await restoredGrants.readGrant(owner, 'linear')).toMatchObject({
      status: 'revoked',
      revision: 2,
      credentials: null,
    });
    expect(
      await restoredGrants.saveAuthorization({
        ownerId: owner,
        provider: 'github',
        accountId: 'synthetic-gh',
        accountName: 'synthetic-gh-account',
        credentials: { accessToken: 'synthetic-late-callback', expiresAt: null },
        expectedRevision: 1,
        now: invalidateAt + 1,
      }),
    ).toBe('conflict');
    expect(
      await restoredLaunchTokens.consume(owner, await hashLaunchToken(ownerLaunch), 1_800_000_004),
    ).toBeNull();
    const githubAfter = await restoredDb
      .prepare(
        'SELECT selection_generation,credentials_ciphertext,credentials_iv,expires_at,refresh_started_at,refresh_lease_token,refresh_lease_expires_at FROM integration_connections WHERE owner_id=? AND provider=?',
      )
      .bind(owner, 'github')
      .first<Record<string, unknown>>();
    expect(githubAfter).toMatchObject({
      selection_generation: 2,
      credentials_ciphertext: null,
      credentials_iv: null,
      expires_at: null,
    });
    const linearAfter = await restoredDb
      .prepare(
        'SELECT status,revision,credentials_ciphertext,credentials_iv,expires_at,refresh_started_at,refresh_lease_token,refresh_lease_expires_at FROM integration_connections WHERE owner_id=? AND provider=?',
      )
      .bind(owner, 'linear')
      .first<Record<string, unknown>>();
    expect(linearAfter).toMatchObject({
      status: 'revoked',
      revision: 2,
      credentials_ciphertext: null,
      credentials_iv: null,
      expires_at: null,
      refresh_started_at: null,
      refresh_lease_token: null,
      refresh_lease_expires_at: null,
    });
    expect(await invalidateRestoredIntegrations(restoredDb, owner, invalidateAt + 1)).toEqual({
      revoked: 0,
      launchTokens: 0,
      browserHandoffs: 0,
      authorizationSessions: 0,
    });
    expect(await restoredGrants.readGrant(otherOwner, 'github')).toMatchObject({
      status: 'connected',
      revision: 1,
      credentials: { accessToken: 'synthetic-foreign-access' },
    });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_launch_tokens WHERE owner_id=?')
        .bind(otherOwner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_browser_handoffs WHERE owner_id=?')
        .bind(otherOwner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM integration_authorization_sessions WHERE owner_id=?')
        .bind(otherOwner)
        .first<{ count: number }>(),
    ).toEqual({ count: 1 });

    const restoredGoalStore = createGoalStore(restoredDb);
    expect(await restoredGoalStore.read(owner, created.goal.id)).toMatchObject({
      revision: 1,
      goal: { status: 'active' },
    });
    const foreignGoal = createGoal({
      id: created.goal.id,
      ownerId: otherOwner,
      actorId: otherOwner,
      title: 'Altro obiettivo sintetico',
      criterion: 'Isolamento proprietari',
      window: created.goal.window,
      progress: created.goal.progress,
      at: '2026-11-30T08:40:00.000Z',
    });
    expect(foreignGoal.ok).toBe(true);
    if (!foreignGoal.ok) throw new Error('Foreign synthetic goal fixture was invalid');
    expect(
      await restoredGoalStore.create(otherOwner, foreignGoal.goal, 'synthetic-foreign-goal-create'),
    ).toMatchObject({ status: 'written' });
    expect(
      await reconcileGoalTombstones(restoredDb, owner, [{ ...tombstones.records[0], ownerId: otherOwner }]),
    ).toEqual([{ goalId: created.goal.id, status: 'invalid' }]);
    expect(await restoredGoalStore.read(owner, created.goal.id)).toMatchObject({
      revision: 1,
      goal: { status: 'active' },
    });
    expect(await reconcileGoalTombstones(restoredDb, owner, tombstones.records)).toEqual([
      { goalId: created.goal.id, status: 'applied', revision: 2 },
    ]);
    expect(await restoredGoalStore.read(otherOwner, created.goal.id)).toMatchObject({
      revision: 1,
      goal: { status: 'active' },
    });
    expect(await reconcileGoalTombstones(restoredDb, owner, tombstones.records)).toEqual([
      { goalId: created.goal.id, status: 'already-deleted', revision: 2 },
    ]);
    expect(
      await reconcileGoalTombstones(restoredDb, owner, [
        { goalId: 'missing-synthetic-goal', ownerId: owner, deletedAt: '2026-11-30T08:41:00.000Z' },
        { goalId: created.goal.id, ownerId: owner, deletedAt: 'not-a-utc-time' },
      ]),
    ).toEqual([
      { goalId: 'missing-synthetic-goal', status: 'missing-target' },
      { goalId: created.goal.id, status: 'invalid' },
    ]);

    const diaryRow = await restoredDb
      .prepare('SELECT text, local_day FROM diary WHERE channel=? AND message_id=? AND owner=?')
      .bind('telegram', 'synthetic-diary-1', owner)
      .first<{ text: string; local_day: string }>();
    expect(diaryRow).toEqual({ text: 'Nota sintetica per la prova di ripristino.', local_day: '2026-11-30' });

    expect(await restoredGoalStore.read(owner, created.goal.id)).toMatchObject({
      revision: 2,
      goal: { status: 'deleted', deletedAt: '2026-11-30T08:41:00.000Z' },
    });
    expect(await restoredGoalStore.list(owner, 20)).toEqual([]);

    const postRestoreSends: string[] = [];
    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async (occurrence) => {
        postRestoreSends.push(occurrence.id);
      },
    });
    expect(await restoredReminders.hasClaim(owner, `${owner}:2026-11-30:09:00`, 1)).toBe(true);
    const restoredReminderSettings = await restoredReminders.read(owner);
    expect(restoredReminderSettings?.settings.deferreds).toEqual([
      {
        occurrence: {
          id: `${owner}:2026-11-30:08:55`,
          owner,
          localDate: '2026-11-30',
          slot: '08:55',
          instant: '2026-11-30T07:55:00.000Z',
        },
        dueAt: '2026-11-30T08:02:00.000Z',
        generation: 2,
      },
    ]);
    expect(await restoredReminders.hasClaim(owner, `${owner}:2026-11-30:08:55`, 2)).toBe(false);
    expect(postRestoreSends).toEqual([]);

    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-11-30T08:03:00.000Z'),
      send: async (occurrence) => {
        postRestoreSends.push(occurrence.id);
      },
    });
    expect(postRestoreSends).toEqual([]);
    expect(await restoredReminders.hasClaim(owner, `${owner}:2026-11-30:08:55`, 2)).toBe(false);

    // Verify elapsed time behavior with a fixed next-day instant: an unclaimed missed slot
    // is not replayed after restoration just because the backup is now running again.
    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-12-01T08:01:00.000Z'),
      send: async (occurrence) => {
        postRestoreSends.push(occurrence.id);
      },
    });
    expect(postRestoreSends).toEqual([]);
  }, 10_000);

  it('recovers reminder removals, settings, receipts, and ambiguous sends after restoring an older SQLite snapshot', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-reminder-restore-'));
    const sourcePath = join(scratch, 'source');
    const backupPath = join(scratch, 'backup');
    const targetPath = join(scratch, 'target');
    source = isolatedD1(`${databaseId}-reminder`, sourcePath);
    const sourceDb = await source.getD1Database('DB');
    await applyMigrations(sourceDb);
    const sourceReminders = createReminderStore(sourceDb);
    const runCommand = (commandId: string, args: string) =>
      handleReminderCommand({
        store: sourceReminders,
        ownerId: owner,
        commandId,
        sentAt: Date.parse('2026-11-30T08:00:00.000Z'),
        defaultTimeZone: 'Europe/Rome',
        args,
      });
    expect(
      await runCommand(
        'reminder-config-original',
        'configura Europe/Rome dom,lun,mar,mer,gio,ven,sab 09:00,10:00',
      ),
    ).toContain('Fatto');

    const backupFile = await backupDatabase(sourcePath, backupPath);
    // Keep an ambiguous delivery claim on a later still-eligible day, separate from the removed slot.
    const sourceOccurrence = {
      id: `${owner}:2026-12-01:09:00`,
      owner,
      localDate: '2026-12-01',
      slot: '09:00',
      instant: '2026-12-01T08:00:00.000Z',
    };
    const sourceSends: string[] = [];
    await dispatchReminders({
      store: sourceReminders,
      ownerId: owner,
      now: new Date('2026-12-01T08:00:00.000Z'),
      send: async (occurrence) => {
        sourceSends.push(occurrence.id);
        throw new Error('synthetic ambiguous delivery');
      },
    });
    expect(sourceSends).toEqual([sourceOccurrence.id]);
    expect(
      await runCommand('reminder-config-after-backup', 'configura Europe/Rome lun,mar 09:00,10:00'),
    ).toContain('Fatto');
    expect(await runCommand('reminder-older-today-command', 'oggi 10:00')).toContain('Oggi ti ricorderò');
    expect(await runCommand('reminder-remove-after-backup', 'oggi rimuovi')).toContain('Tolti');
    const recovery = await readReminderRecovery(sourceDb, owner);
    const sourceCurrent = await sourceReminders.read(owner);
    expect(sourceCurrent?.settings.todayOverride?.slots).toEqual([]);

    restored = await restoreDatabase(`${databaseId}-reminder`, backupFile, targetPath);
    const restoredDb = await restored.getD1Database('DB');
    const restoredReminders = createReminderStore(restoredDb);
    const foreign = 'synthetic-foreign-reminder-owner';
    expect(
      await restoredReminders.write(
        foreign,
        null,
        {
          policy: { owner: foreign, timeZone: 'Europe/Rome', weekdays: [1], slots: ['12:00'] },
          paused: false,
        },
        'foreign-reminder',
      ),
    ).toBe('written');
    const older = await restoredReminders.read(owner);
    expect(older?.settings.paused).toBe(false);
    expect(older?.settings.policy.slots).toEqual(['09:00', '10:00']);
    expect(older?.settings.todayOverride).toBeUndefined();

    expect(await reconcileReminderRecovery(restoredDb, owner, recovery)).toBe('applied');
    expect(await reconcileReminderRecovery(restoredDb, owner, recovery)).toBe('already-current');
    expect(await restoredReminders.read(owner)).toMatchObject({
      settings: {
        paused: false,
        policy: { weekdays: [1, 2], slots: ['09:00', '10:00'] },
        todayOverride: { slots: [] },
      },
    });
    expect(await restoredReminders.hasClaim(owner, sourceOccurrence.id, 1)).toBe(true);
    const sends: string[] = [];
    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-11-30T08:00:00.000Z'),
      send: async (occurrence) => {
        sends.push(occurrence.id);
      },
    });
    expect(sends).toEqual([]);
    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-12-01T08:00:00.000Z'),
      send: async (occurrence) => {
        sends.push(occurrence.id);
      },
    });
    expect(sends).toEqual([]);
    await dispatchReminders({
      store: restoredReminders,
      ownerId: owner,
      now: new Date('2026-12-01T09:00:00.000Z'),
      send: async (occurrence) => {
        sends.push(occurrence.id);
      },
    });
    expect(sends).toEqual([`${owner}:2026-12-01:10:00`]);
    expect(
      await restoredDb
        .prepare('SELECT outcome FROM reminder_claims WHERE owner_id=? AND occurrence_id=? AND generation=1')
        .bind(owner, sourceOccurrence.id)
        .first(),
    ).toEqual({ outcome: 'unknown' });
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM reminder_mutations WHERE owner_id=? AND command_id=?')
        .bind(owner, 'reminder-remove-after-backup')
        .first(),
    ).toEqual({ count: 1 });
    const stale = await handleReminderCommand({
      store: restoredReminders,
      ownerId: owner,
      commandId: 'reminder-older-today-command',
      sentAt: Date.parse('2026-11-30T08:00:00.000Z'),
      defaultTimeZone: 'Europe/Rome',
      args: 'oggi 10:00',
    });
    expect(stale).toContain('Oggi ti ricorderò');
    expect(await restoredReminders.read(owner)).toMatchObject({
      settings: {
        paused: false,
        policy: { weekdays: [1, 2], slots: ['09:00', '10:00'] },
        todayOverride: { slots: [] },
      },
    });

    const beforeConflict = await restoredReminders.read(owner);
    const conflict = await reconcileReminderRecovery(restoredDb, owner, {
      ...recovery,
      settings: {
        ...recovery.settings,
        json: recovery.settings!.json.replace('"paused":false', '"paused":true'),
      },
    });
    expect(conflict).toBe('conflict');
    expect(await restoredReminders.read(owner)).toEqual(beforeConflict);
    expect(await restoredReminders.read(foreign)).toMatchObject({
      settings: { policy: { slots: ['12:00'] } },
    });
  }, 10_000);

  it('preserves Buddy demo migrations 0019–0022 through an isolated SQLite snapshot and restore', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-demo-restore-'));
    const sourcePath = join(scratch, 'source');
    const backupPath = join(scratch, 'backup');
    const targetPath = join(scratch, 'target');
    const dbName = `${databaseId}-demo-restore`;
    const demoOwner = 'synthetic-demo-restore-owner';
    const noteDay = '2026-11-30';
    const noteId = 'synthetic-demo-telegram-note';

    source = isolatedD1(dbName, sourcePath);
    const sourceDb = await source.getD1Database('DB');
    await applyMigrations(sourceDb);

    // Exercise the new task command receipts through the application helper.
    const tasks = createTaskStore(sourceDb);
    expect(
      await tasks.add({
        ownerId: demoOwner,
        taskId: 'demo-open-task',
        title: 'Rivedere il piano pilota',
        dueDate: '2026-12-01',
        area: 'pilot',
        createdAt: '2026-11-30T09:00:00.000Z',
        commandId: 'demo-open-create',
      }),
    ).toEqual({ status: 'written' });
    expect(
      await tasks.add({
        ownerId: demoOwner,
        taskId: 'demo-done-task',
        title: 'Inviare il riepilogo',
        createdAt: '2026-11-29T09:00:00.000Z',
        commandId: 'demo-done-create',
      }),
    ).toEqual({ status: 'written' });
    expect(
      await tasks.complete({
        ownerId: demoOwner,
        taskId: 'demo-done-task',
        completedAt: '2026-11-30T10:00:00.000Z',
        commandId: 'demo-done-complete',
      }),
    ).toEqual({ status: 'written' });

    await sourceDb
      .prepare(
        "INSERT INTO diary(channel,message_id,owner,text,receipt,sent_at,local_day) VALUES('telegram',?,?,?,'sent',?,?)",
      )
      .bind(
        noteId,
        demoOwner,
        'Il test pilota locale è iniziato.',
        Date.parse('2026-11-30T08:30:00Z'),
        noteDay,
      )
      .run();
    await sourceDb
      .prepare('INSERT INTO daily_note_days(owner_id,local_day,input_version,final_version) VALUES(?,?,1,1)')
      .bind(demoOwner, noteDay)
      .run();
    await sourceDb
      .prepare(
        'INSERT INTO daily_note_revisions(owner_id,local_day,input_version,finalized_at,source_snapshot_json,considerations_json,facts_json) VALUES(?,?,1,?,?,?,?)',
      )
      .bind(
        demoOwner,
        noteDay,
        Date.parse('2026-11-30T23:00:00Z'),
        JSON.stringify([
          {
            messageId: noteId,
            sentAt: Date.parse('2026-11-30T08:30:00Z'),
            text: 'Il test pilota locale è iniziato.',
          },
        ]),
        JSON.stringify({ text: 'Avvio del pilota locale.' }),
        JSON.stringify([
          { type: 'progress', description: 'Il test pilota locale è iniziato.', sourceNoteId: noteId },
        ]),
      )
      .run();

    const intents = createDiaryIntentStore(sourceDb);
    expect(
      await intents.getOrCreate({
        ownerId: demoOwner,
        messageId: 'demo-clarify-message',
        intent: 'clarify',
        text: 'Ho spostato la riunione al martedì.',
        sentAt: Date.parse('2026-11-30T11:00:00Z'),
        localDay: noteDay,
        now: Date.parse('2026-11-30T11:01:00Z'),
      }),
    ).toMatchObject({ intent: 'clarify', text: 'Ho spostato la riunione al martedì.', localDay: noteDay });
    expect(
      await intents.choose({
        ownerId: demoOwner,
        messageId: 'demo-clarify-message',
        choice: 'save',
        now: Date.parse('2026-11-30T11:02:00Z'),
      }),
    ).toMatchObject({ accepted: true, record: { choice: 'save' } });
    await sourceDb
      .prepare(
        "INSERT INTO diary_briefing_claims(owner_id,local_day,slot,claimed_at,outcome,recorded_at) VALUES(?,?,'evening',?,'unknown',?)",
      )
      .bind(demoOwner, noteDay, '2026-11-30T19:00:00.000Z', '2026-11-30 19:01:00')
      .run();

    // Snapshot the complete D1 artifact, which includes every table created or altered by 0019–0022.
    const backupFile = await backupDatabase(sourcePath, backupPath);
    await source.dispose();
    source = undefined;
    restored = await restoreDatabase(dbName, backupFile, targetPath);
    const restoredDb = await restored.getD1Database('DB');

    const restoredTasks = createTaskStore(restoredDb);
    expect(await restoredTasks.list(demoOwner, { status: 'open' })).toMatchObject([
      { id: 'demo-open-task', title: 'Rivedere il piano pilota' },
    ]);
    expect(await restoredTasks.list(demoOwner, { status: 'completed' })).toMatchObject([
      { id: 'demo-done-task', title: 'Inviare il riepilogo' },
    ]);
    expect(
      await restoredTasks.add({
        ownerId: demoOwner,
        taskId: 'demo-open-task',
        title: 'Rivedere il piano pilota',
        dueDate: '2026-12-01',
        area: 'pilot',
        createdAt: '2026-11-30T09:00:00.000Z',
        commandId: 'demo-open-create',
      }),
    ).toEqual({ status: 'replay' });
    expect(await restoredTasks.list(demoOwner, { status: 'all' })).toHaveLength(2);

    expect(await createDailyNoteStore(restoredDb).readLatest(demoOwner, noteDay)).toMatchObject({
      version: 1,
      considerations: { text: 'Avvio del pilota locale.' },
      sourceSnapshot: [{ messageId: noteId, text: 'Il test pilota locale è iniziato.' }],
      facts: [{ sourceNoteId: noteId, description: 'Il test pilota locale è iniziato.' }],
    });
    expect(
      await createDiaryIntentStore(restoredDb).read(
        demoOwner,
        'demo-clarify-message',
        Date.parse('2026-11-30T12:00:00Z'),
      ),
    ).toMatchObject({
      intent: 'clarify',
      choice: 'save',
      text: 'Ho spostato la riunione al martedì.',
      localDay: noteDay,
    });
    expect(
      await createDiaryIntentStore(restoredDb).choose({
        ownerId: demoOwner,
        messageId: 'demo-clarify-message',
        choice: 'today',
        now: Date.parse('2026-11-30T12:01:00Z'),
      }),
    ).toMatchObject({ accepted: false, record: { choice: 'save' } });
    const recoveredClaim = await restoredDb
      .prepare('SELECT outcome FROM diary_briefing_claims WHERE owner_id=? AND local_day=? AND slot=?')
      .bind(demoOwner, noteDay, 'evening')
      .first();
    expect(recoveredClaim).toEqual({ outcome: 'unknown' });

    let sends = 0;
    await dispatchDiaryBriefing({
      db: restoredDb,
      ownerId: demoOwner,
      now: new Date('2026-11-30T19:05:00.000Z'),
      timeZone: 'UTC',
      slots: { evening: '19:00' },
      send: async () => {
        sends += 1;
      },
      eveningRecap: async () => ({
        text: 'Avvio del pilota locale.',
        version: 1,
        facts: [{ type: 'progress', description: 'Il test pilota locale è iniziato.', sourceNoteId: noteId }],
      }),
    });
    expect(sends).toBe(0);
    expect(
      await restoredDb
        .prepare('SELECT COUNT(*) AS count FROM tasks WHERE owner_id=?')
        .bind(demoOwner)
        .first(),
    ).toEqual({ count: 2 });
  }, 20_000);

  it('exports and atomically restores reminder history beyond 500 receipts and claims', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-reminder-long-history-'));
    const sourcePath = join(scratch, 'source');
    const targetPath = join(scratch, 'target');
    const longOwner = 'synthetic-reminder-long-history-owner';
    const dbName = `${databaseId}-reminder-long-history`;
    source = isolatedD1(dbName, sourcePath);
    const sourceDb = await source.getD1Database('DB');
    await applyMigrations(sourceDb);
    const policy = {
      owner: longOwner,
      timeZone: 'Europe/Rome',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      slots: ['09:00'],
    };
    const settingsJson = JSON.stringify({ policy, paused: false });
    const historySize = 520;
    const mutations = Array.from({ length: historySize }, (_, index) => ({
      commandId: `receipt-${String(historySize - index).padStart(4, '0')}`,
      version: index + 1,
    }));
    const claims = Array.from({ length: historySize }, (_, index) => {
      const day = new Date(Date.UTC(2026, 0, historySize - index));
      const localDate = day.toISOString().slice(0, 10);
      const occurrence = {
        id: `${longOwner}:${localDate}:09:00`,
        owner: longOwner,
        localDate,
        slot: '09:00',
        instant: `${localDate}T08:00:00.000Z`,
      };
      return {
        occurrenceId: occurrence.id,
        generation: 1,
        occurrenceJson: JSON.stringify(occurrence),
        claimedAt: `${localDate}T08:00:00.000Z`,
        outcome: index % 2 === 0 ? 'sent' : 'unknown',
        recordedAt: `${localDate} 08:01:00`,
      };
    });
    await sourceDb
      .prepare('INSERT INTO reminder_settings(owner_id,version,settings_json) VALUES(?,?,?)')
      .bind(longOwner, historySize, settingsJson)
      .run();
    await sourceDb
      .prepare(`INSERT INTO reminder_mutations(owner_id,command_id,result_version)
        SELECT ?,json_extract(value,'$.commandId'),json_extract(value,'$.version') FROM json_each(?) ORDER BY CAST(key AS INTEGER)`)
      .bind(longOwner, JSON.stringify(mutations))
      .run();
    await sourceDb
      .prepare(`INSERT INTO reminder_claims(owner_id,occurrence_id,generation,occurrence_json,claimed_at,outcome,recorded_at)
        SELECT ?,json_extract(value,'$.occurrenceId'),json_extract(value,'$.generation'),json_extract(value,'$.occurrenceJson'),json_extract(value,'$.claimedAt'),json_extract(value,'$.outcome'),json_extract(value,'$.recordedAt') FROM json_each(?) ORDER BY CAST(key AS INTEGER)`)
      .bind(longOwner, JSON.stringify(claims))
      .run();

    const exported = await readReminderRecovery(sourceDb, longOwner);
    expect(exported.mutations).toEqual(mutations);
    expect(exported.claims).toEqual(claims);
    expect(exported.mutations).toHaveLength(historySize);
    expect(exported.claims).toHaveLength(historySize);
    expect(exported.claims[0]?.occurrenceId).toBe(claims[0]?.occurrenceId);
    expect(
      exported.claims[0]?.occurrenceId.localeCompare(exported.claims.at(-1)!.occurrenceId),
    ).toBeGreaterThan(0);

    emptyTarget = isolatedD1(dbName, targetPath);
    const targetDb = await emptyTarget.getD1Database('DB');
    await applyMigrations(targetDb);
    const foreign = 'synthetic-reminder-long-history-foreign-owner';
    await targetDb
      .prepare('INSERT INTO reminder_settings(owner_id,version,settings_json) VALUES(?,?,?)')
      .bind(foreign, 1, JSON.stringify({ policy: { ...policy, owner: foreign }, paused: false }))
      .run();
    await targetDb
      .prepare('INSERT INTO reminder_mutations(owner_id,command_id,result_version) VALUES(?,?,?)')
      .bind(foreign, 'foreign-reminder-initial', 1)
      .run();
    const olderHistory = {
      settings: { version: 510, json: settingsJson },
      mutations: mutations.slice(0, 510),
      claims: claims.slice(0, 510),
    };
    expect(await reconcileReminderRecovery(targetDb, longOwner, olderHistory)).toBe('applied');
    expect(await readReminderRecovery(targetDb, longOwner)).toEqual(olderHistory);
    expect(await reconcileReminderRecovery(targetDb, longOwner, exported)).toBe('applied');
    const recovered = await readReminderRecovery(targetDb, longOwner);
    expect(recovered).toEqual(exported);
    expect(await reconcileReminderRecovery(targetDb, longOwner, olderHistory)).toBe('conflict');
    expect(await reconcileReminderRecovery(targetDb, longOwner, exported)).toBe('already-current');
    expect(await readReminderRecovery(targetDb, longOwner)).toEqual(exported);
    expect(await readReminderRecovery(targetDb, foreign)).toMatchObject({
      settings: { version: 1 },
      mutations: [{ commandId: 'foreign-reminder-initial', version: 1 }],
      claims: [],
    });
    expect(
      await targetDb
        .prepare('SELECT COUNT(*) AS count FROM reminder_mutations WHERE owner_id=?')
        .bind(longOwner)
        .first(),
    ).toEqual({ count: historySize });
    expect(
      await targetDb
        .prepare('SELECT COUNT(*) AS count FROM reminder_claims WHERE owner_id=?')
        .bind(longOwner)
        .first(),
    ).toEqual({ count: historySize });
  }, 20_000);

  it('accepts a large UTF-8 receipt and rejects the combined D1 history over the byte bound', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-reminder-oversized-history-'));
    const targetPath = join(scratch, 'target');
    const oversizedOwner = 'synthetic-reminder-oversized-history-owner';
    emptyTarget = isolatedD1(`${databaseId}-reminder-oversized-history`, targetPath);
    const db = await emptyTarget.getD1Database('DB');
    await applyMigrations(db);
    const settings = {
      policy: { owner: oversizedOwner, timeZone: 'Europe/Rome', weekdays: [1], slots: ['09:00'] },
      paused: false,
    };
    const reminders = createReminderStore(db);
    const unicode = 'è'.repeat(550_000);
    expect(await reminders.write(oversizedOwner, null, settings, `a${unicode}`)).toBe('written');
    const withinBudget = await readReminderRecovery(db, oversizedOwner);
    expect(withinBudget.mutations).toHaveLength(1);
    expect(new TextEncoder().encode(withinBudget.mutations[0]!.commandId).length).toBe(1_100_001);

    expect(await reminders.write(oversizedOwner, 1, settings, `b${unicode}`)).toBe('written');
    await expect(readReminderRecovery(db, oversizedOwner)).rejects.toThrow(
      'Unable to read valid reminder recovery data',
    );
  }, 20_000);

  it('serializes overlapping reminder recovery commits against the preflight target', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'buddy-reminder-race-'));
    const targetPath = join(scratch, 'target');
    emptyTarget = isolatedD1(`${databaseId}-reminder-race`, targetPath);
    const db = await emptyTarget.getD1Database('DB');
    await applyMigrations(db);

    const raceOwner = 'synthetic-reminder-recovery-race-owner';
    const settings = {
      policy: {
        owner: raceOwner,
        timeZone: 'Europe/Rome',
        weekdays: [1, 2, 3, 4, 5, 6, 0],
        slots: ['09:00'],
      },
      paused: false,
    };
    const json = JSON.stringify(settings);
    const manifest = (commandId: string) => ({
      settings: { version: 2, json },
      mutations: [
        { commandId: 'race-command-base', version: 1 },
        { commandId, version: 2 },
      ],
      claims: [],
    });
    const left = manifest('race-command-left');
    const right = manifest('race-command-right');

    let arrived = 0;
    let release!: () => void;
    const bothAtBatch = new Promise<void>((resolve) => (release = resolve));
    const barrierDb = {
      prepare: db.prepare.bind(db),
      async batch(statements: D1PreparedStatement[]) {
        arrived += 1;
        if (arrived === 2) release();
        await bothAtBatch;
        return db.batch(statements);
      },
    } as Pick<D1Database, 'prepare' | 'batch'>;

    const outcomes = await Promise.all([
      reconcileReminderRecovery(barrierDb, raceOwner, left),
      reconcileReminderRecovery(barrierDb, raceOwner, right),
    ]);
    expect(outcomes.filter((outcome) => outcome === 'applied')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'conflict')).toHaveLength(1);

    const winner = outcomes[0] === 'applied' ? left : right;
    const final = await readReminderRecovery(db, raceOwner);
    expect(final.settings).toEqual({ version: 2, json });
    expect(final.mutations).toEqual(winner.mutations);
    expect(final.mutations).toHaveLength(2);
    expect(final.mutations.filter((item) => item.version === 2)).toHaveLength(1);
    expect(final.mutations.find((item) => item.version === 2)?.commandId).toMatch(/^race-command-/);
    expect(await reconcileReminderRecovery(db, raceOwner, winner)).toBe('already-current');
  }, 10_000);
});
