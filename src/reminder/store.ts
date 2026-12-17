import { Option, Schema } from 'effect';
import {
  reminderLocalDate,
  reminderOccurrence,
  reminderPolicy,
  reminderSlots,
  type ReminderOccurrence,
} from './policy.ts';

const generation = Schema.Int.check(Schema.isGreaterThan(0));
const deferredReminder = Schema.Struct({
  occurrence: reminderOccurrence,
  dueAt: Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value)))),
  generation,
});
export const reminderSettingsInput = Schema.Struct({
  policy: reminderPolicy,
  paused: Schema.Boolean,
  todayOverride: Schema.optional(Schema.Struct({ localDate: reminderLocalDate, slots: reminderSlots })),
  deferred: Schema.optional(deferredReminder),
  deferreds: Schema.optional(Schema.Array(deferredReminder)),
});
/** Compatibility input accepted at persistence boundaries; consumers receive only the canonical model. */
export type ReminderSettingsInput = typeof reminderSettingsInput.Type;
export type ReminderSettings = Omit<ReminderSettingsInput, 'deferred' | 'deferreds'> & {
  deferreds: readonly (typeof deferredReminder.Type)[];
};
const decodeSettingsInput = Schema.decodeUnknownOption(reminderSettingsInput);
const isOccurrence = Schema.is(reminderOccurrence);
const decodeStoredSettings = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeStoredOccurrence = Schema.decodeUnknownOption(Schema.fromJsonString(reminderOccurrence));

/** Validate untrusted settings once and merge the legacy snooze into the canonical collection. */
export function normalizeReminderSettings(value: unknown, ownerId: string): ReminderSettings | null {
  const parsed = decodeSettingsInput(value);
  if (Option.isNone(parsed)) return null;
  const { deferred, deferreds = [], ...settings } = parsed.value;
  if (
    settings.policy.owner !== ownerId ||
    (deferred && deferred.occurrence.owner !== ownerId) ||
    deferreds.some((item) => item.occurrence.owner !== ownerId)
  )
    return null;
  const legacyAlreadyPresent =
    deferred &&
    deferreds.some(
      (item) => item.occurrence.id === deferred.occurrence.id && item.generation === deferred.generation,
    );
  return { ...settings, deferreds: deferred && !legacyAlreadyPresent ? [...deferreds, deferred] : deferreds };
}

export function decodeReminderSettings(json: string, ownerId: string): ReminderSettings | null {
  const parsed = decodeStoredSettings(json);
  return Option.isNone(parsed) ? null : normalizeReminderSettings(parsed.value, ownerId);
}

export type StoredReminderSettings = { settings: ReminderSettings; version: number };

export type ReminderStore = {
  read(ownerId: string): Promise<StoredReminderSettings | null>;
  write(
    ownerId: string,
    expectedVersion: number | null,
    settings: ReminderSettingsInput,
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
type ClaimRow = { occurrence_id: string; occurrence_json: string; generation: number };

function decodeSettings(row: SettingsRow, ownerId: string): StoredReminderSettings | null {
  const settings = decodeReminderSettings(row.settings_json, ownerId);
  return settings ? { settings, version: row.version } : null;
}

/** Durable, owner-scoped reminder settings and at-most-once dispatch claims. */
export function createReminderStore(db: D1Database): ReminderStore {
  return {
    async read(ownerId) {
      const row = await db
        .prepare('SELECT settings_json, version FROM reminder_settings WHERE owner_id=?')
        .bind(ownerId)
        .first<SettingsRow>();
      return row ? decodeSettings(row, ownerId) : null;
    },

    async write(ownerId, expectedVersion, settings, commandId) {
      const normalized = normalizeReminderSettings(settings, ownerId);
      if (
        !ownerId ||
        !commandId ||
        !normalized ||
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
      const encoded = JSON.stringify(normalized);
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
        !isOccurrence(occurrence) ||
        occurrence.owner !== ownerId ||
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
          "SELECT occurrence_id, occurrence_json, generation FROM reminder_claims WHERE owner_id=? AND outcome='sent' " +
            (occurrenceId ? 'AND occurrence_id=? ' : '') +
            'ORDER BY recorded_at DESC, claimed_at DESC, rowid DESC LIMIT 1',
        )
        .bind(...(occurrenceId ? [ownerId, occurrenceId] : [ownerId]))
        .first<ClaimRow>();
      if (!row) return null;
      const occurrence = decodeStoredOccurrence(row.occurrence_json);
      if (
        Option.isNone(occurrence) ||
        occurrence.value.owner !== ownerId ||
        occurrence.value.id !== row.occurrence_id
      )
        return null;
      return { occurrence: occurrence.value, generation: row.generation };
    },
  };
}
