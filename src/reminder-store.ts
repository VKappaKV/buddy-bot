import type { ReminderOccurrence, ReminderPolicy } from './reminders.ts';

export type ReminderSettings = {
  policy: ReminderPolicy;
  paused: boolean;
  todayOverride?: { localDate: string; slots: readonly string[] };
  deferred?: { occurrence: ReminderOccurrence; dueAt: string; generation: number };
  deferreds?: readonly { occurrence: ReminderOccurrence; dueAt: string; generation: number }[];
};

export type StoredReminderSettings = { settings: ReminderSettings; version: number };

export type ReminderStore = {
  read(ownerId: string): Promise<StoredReminderSettings | null>;
  write(
    ownerId: string,
    expectedVersion: number | null,
    settings: ReminderSettings,
    commandId: string,
  ): Promise<'written' | 'replay' | 'conflict'>;
  claim(
    ownerId: string,
    version: number,
    occurrence: ReminderOccurrence,
    generation: number,
    at: string,
  ): Promise<boolean>;
  record(
    ownerId: string,
    occurrenceId: string,
    generation: number,
    outcome: 'sent' | 'unknown',
  ): Promise<void>;
  hasClaim(ownerId: string, occurrenceId: string, generation: number): Promise<boolean>;
  lastSent(
    ownerId: string,
    occurrenceId?: string,
  ): Promise<{ occurrence: ReminderOccurrence; generation: number } | null>;
};

type SettingsRow = { settings_json: string; version: number };
type ClaimRow = { occurrence_json: string; generation: number };

function decodeSettings(row: SettingsRow): StoredReminderSettings | null {
  try {
    const settings = JSON.parse(row.settings_json) as ReminderSettings;
    if (
      !settings ||
      typeof settings !== 'object' ||
      !settings.policy ||
      typeof settings.paused !== 'boolean'
    ) {
      return null;
    }
    settings.deferreds = [
      ...(Array.isArray(settings.deferreds) ? settings.deferreds : []),
      ...(settings.deferred &&
      !settings.deferreds?.some(
        (item) =>
          item.occurrence.id === settings.deferred!.occurrence.id &&
          item.generation === settings.deferred!.generation,
      )
        ? [settings.deferred]
        : []),
    ];
    delete settings.deferred;
    return { settings, version: row.version };
  } catch {
    return null;
  }
}

/** Durable, owner-scoped reminder settings and at-most-once dispatch claims. */
export function createReminderStore(db: D1Database): ReminderStore {
  return {
    async read(ownerId) {
      const row = await db
        .prepare('SELECT settings_json, version FROM reminder_settings WHERE owner_id=?')
        .bind(ownerId)
        .first<SettingsRow>();
      return row ? decodeSettings(row) : null;
    },

    async write(ownerId, expectedVersion, settings, commandId) {
      if (
        !ownerId ||
        !commandId ||
        settings.policy.owner !== ownerId ||
        (settings.deferred && settings.deferred.occurrence.owner !== ownerId) ||
        (settings.deferreds ?? []).some((item) => item.occurrence.owner !== ownerId) ||
        (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1))
      ) {
        return 'conflict';
      }
      const prior = await db
        .prepare('SELECT result_version FROM reminder_mutations WHERE owner_id=? AND command_id=?')
        .bind(ownerId, commandId)
        .first<{ result_version: number }>();
      if (prior) return 'replay';

      const nextVersion = (expectedVersion ?? 0) + 1;
      const encoded = JSON.stringify(settings);
      const mutation = db
        .prepare(
          'INSERT INTO reminder_mutations (owner_id, command_id, result_version) SELECT ?, ?, ? WHERE ' +
            (expectedVersion === null
              ? 'NOT EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=?)'
              : 'EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=? AND version=?)') +
            ' ON CONFLICT(owner_id, command_id) DO NOTHING',
        )
        .bind(
          ...(expectedVersion === null
            ? [ownerId, commandId, nextVersion, ownerId]
            : [ownerId, commandId, nextVersion, ownerId, expectedVersion]),
        );
      const save =
        expectedVersion === null
          ? db
              .prepare(
                'INSERT INTO reminder_settings (owner_id, version, settings_json) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM reminder_mutations WHERE owner_id=? AND command_id=? AND result_version=?) ON CONFLICT(owner_id) DO NOTHING',
              )
              .bind(ownerId, nextVersion, encoded, ownerId, commandId, nextVersion)
          : db
              .prepare(
                'UPDATE reminder_settings SET version=?, settings_json=? WHERE owner_id=? AND version=? AND EXISTS (SELECT 1 FROM reminder_mutations WHERE owner_id=? AND command_id=? AND result_version=?)',
              )
              .bind(nextVersion, encoded, ownerId, expectedVersion, ownerId, commandId, nextVersion);
      const result = await db.batch([mutation, save]);
      if ((result[1]?.meta?.changes ?? 0) > 0) return 'written';

      const receipt = await db
        .prepare('SELECT result_version FROM reminder_mutations WHERE owner_id=? AND command_id=?')
        .bind(ownerId, commandId)
        .first<{ result_version: number }>();
      return receipt ? 'replay' : 'conflict';
    },

    async claim(ownerId, version, occurrence, generation, at) {
      if (
        !ownerId ||
        occurrence.owner !== ownerId ||
        !occurrence.id ||
        !Number.isInteger(generation) ||
        generation < 1
      ) {
        return false;
      }
      const result = await db
        .prepare(
          'INSERT INTO reminder_claims (owner_id, occurrence_id, generation, occurrence_json, claimed_at) ' +
            "SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=? AND version=? AND json_extract(settings_json, '$.paused')=0) " +
            'ON CONFLICT(owner_id, occurrence_id, generation) DO NOTHING',
        )
        .bind(ownerId, occurrence.id, generation, JSON.stringify(occurrence), at, ownerId, version)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },

    async record(ownerId, occurrenceId, generation, outcome) {
      await db
        .prepare(
          'UPDATE reminder_claims SET outcome=?, recorded_at=CURRENT_TIMESTAMP WHERE owner_id=? AND occurrence_id=? AND generation=? AND outcome IS NULL',
        )
        .bind(outcome, ownerId, occurrenceId, generation)
        .run();
    },

    async hasClaim(ownerId, occurrenceId, generation) {
      return Boolean(
        await db
          .prepare(
            'SELECT 1 AS claimed FROM reminder_claims WHERE owner_id=? AND occurrence_id=? AND generation=?',
          )
          .bind(ownerId, occurrenceId, generation)
          .first(),
      );
    },

    async lastSent(ownerId, occurrenceId) {
      const row = await db
        .prepare(
          "SELECT occurrence_json, generation FROM reminder_claims WHERE owner_id=? AND outcome='sent' " +
            (occurrenceId ? 'AND occurrence_id=? ' : '') +
            'ORDER BY recorded_at DESC, claimed_at DESC, rowid DESC LIMIT 1',
        )
        .bind(...(occurrenceId ? [ownerId, occurrenceId] : [ownerId]))
        .first<ClaimRow>();
      if (!row) return null;
      try {
        return {
          occurrence: JSON.parse(row.occurrence_json) as ReminderOccurrence,
          generation: row.generation,
        };
      } catch {
        return null;
      }
    },
  };
}
