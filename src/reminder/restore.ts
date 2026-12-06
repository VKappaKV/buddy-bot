import { isLocalMinute, isTimeZone, isUtcInstant } from '../calendar.ts';
import type { ReminderOccurrence, ReminderPolicy } from './policy.ts';
import type { ReminderSettings } from './store.ts';

export type ReminderRecoverySnapshot = {
  settings: { version: number; json: string } | null;
  mutations: { commandId: string; version: number }[];
  claims: {
    occurrenceId: string;
    generation: number;
    occurrenceJson: string;
    claimedAt: string;
    outcome: null | 'sent' | 'unknown';
    recordedAt: string | null;
  }[];
};

const MAX_BYTES = 1_900_000;
const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

const RECOVERY_SNAPSHOT_SQL = `WITH settings AS (
       SELECT version, settings_json, length(CAST(settings_json AS BLOB)) AS settings_bytes
       FROM reminder_settings WHERE owner_id=?
     ), mutations AS (
       SELECT rowid AS recovery_order, json_object('commandId',command_id,'version',result_version) AS encoded
       FROM reminder_mutations WHERE owner_id=?
     ), mutation_size AS (
       SELECT COALESCE(SUM(length(CAST(encoded AS BLOB))),0) +
         CASE WHEN COUNT(*)=0 THEN 2 ELSE COUNT(*)+1 END AS bytes FROM mutations
     ), claims AS (
       SELECT rowid AS recovery_order, json_object('occurrenceId',occurrence_id,'generation',generation,'occurrenceJson',occurrence_json,
           'claimedAt',claimed_at,'outcome',outcome,'recordedAt',recorded_at) AS encoded
       FROM reminder_claims WHERE owner_id=?
     ), claim_size AS (
       SELECT COALESCE(SUM(length(CAST(encoded AS BLOB))),0) +
         CASE WHEN COUNT(*)=0 THEN 2 ELSE COUNT(*)+1 END AS bytes FROM claims
     ), budget AS (
       SELECT COALESCE((SELECT settings_bytes FROM settings),0) +
         (SELECT bytes FROM mutation_size) + (SELECT bytes FROM claim_size) AS bytes
     )
     SELECT (SELECT version FROM settings) AS version,
       CASE WHEN (SELECT bytes FROM budget)<=${MAX_BYTES} THEN (SELECT settings_json FROM settings) ELSE NULL END AS settings_json,
       CASE WHEN (SELECT bytes FROM budget)<=${MAX_BYTES} THEN
         (SELECT json_group_array(json(encoded)) FROM (SELECT encoded FROM mutations ORDER BY recovery_order))
         ELSE NULL END AS mutations_json,
       CASE WHEN (SELECT bytes FROM budget)<=${MAX_BYTES} THEN
         (SELECT json_group_array(json(encoded)) FROM (SELECT encoded FROM claims ORDER BY recovery_order))
         ELSE NULL END AS claims_json`;

function parseRecoveryJson(value: unknown): unknown {
  if (typeof value !== 'string' || utf8Bytes(value) > MAX_BYTES) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

const validSlots = (slots: unknown): slots is string[] =>
  Array.isArray(slots) && slots.every(isLocalMinute) && new Set(slots).size === slots.length;

function sqliteTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return false;
  const parsed = Date.parse(`${value.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19).replace('T', ' ') === value;
}

function validOccurrence(value: unknown, ownerId: string): value is ReminderOccurrence {
  if (!value || typeof value !== 'object') return false;
  const item = value as ReminderOccurrence;
  return (
    item.owner === ownerId &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    item.id === `${ownerId}:${item.localDate}:${item.slot}` &&
    /^\d{4}-\d\d-\d\d$/.test(item.localDate) &&
    isLocalMinute(item.slot) &&
    isUtcInstant(item.instant)
  );
}

function validPolicy(value: unknown, ownerId: string): value is ReminderPolicy {
  if (!value || typeof value !== 'object') return false;
  const policy = value as ReminderPolicy;
  if (
    policy.owner !== ownerId ||
    typeof policy.timeZone !== 'string' ||
    !policy.timeZone.trim() ||
    !Array.isArray(policy.weekdays) ||
    !validSlots(policy.slots)
  )
    return false;
  if (
    policy.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
    new Set(policy.weekdays).size !== policy.weekdays.length
  )
    return false;
  return isTimeZone(policy.timeZone);
}

function validSettings(json: string, ownerId: string): boolean {
  const settings = parseRecoveryJson(json) as ReminderSettings | null;
  if (
    !settings ||
    typeof settings !== 'object' ||
    !validPolicy(settings.policy, ownerId) ||
    typeof settings.paused !== 'boolean'
  )
    return false;
  const { todayOverride, deferreds, deferred } = settings;
  if (
    todayOverride &&
    (!/^\d{4}-\d\d-\d\d$/.test(todayOverride.localDate) || !validSlots(todayOverride.slots))
  )
    return false;
  if (deferreds != null && typeof deferreds[Symbol.iterator] !== 'function') return false;
  return [...(deferreds ?? []), ...(deferred ? [deferred] : [])].every((item) =>
    Boolean(
      item &&
      validOccurrence(item.occurrence, ownerId) &&
      isUtcInstant(item.dueAt) &&
      Number.isInteger(item.generation) &&
      item.generation > 0,
    ),
  );
}

/** Read the complete bounded recovery state for one owner from a single SQLite read snapshot. */
export async function readReminderRecovery(
  db: Pick<D1Database, 'prepare'>,
  ownerId: string,
): Promise<ReminderRecoverySnapshot> {
  return (await readReminderRecoveryState(db, ownerId)).snapshot;
}

type RecoveryRow = {
  version: number | null;
  settings_json: string | null;
  mutations_json: string;
  claims_json: string;
};

async function readReminderRecoveryState(db: Pick<D1Database, 'prepare'>, ownerId: string) {
  if (!ownerId) throw new Error('Invalid reminder recovery owner');
  const row = await db.prepare(RECOVERY_SNAPSHOT_SQL).bind(ownerId, ownerId, ownerId).first<RecoveryRow>();
  if (!row) throw new Error('Incomplete reminder recovery read');
  try {
    if (
      (row.settings_json !== null &&
        (typeof row.settings_json !== 'string' || utf8Bytes(row.settings_json) > MAX_BYTES)) ||
      typeof row.mutations_json !== 'string' ||
      typeof row.claims_json !== 'string' ||
      utf8Bytes(row.mutations_json) +
        utf8Bytes(row.claims_json) +
        (row.settings_json ? utf8Bytes(row.settings_json) : 0) >
        MAX_BYTES
    )
      throw new Error('Invalid reminder recovery bounds');
    const snapshot = validateSnapshot(
      {
        settings: row.settings_json === null ? null : { version: row.version, json: row.settings_json },
        mutations: JSON.parse(row.mutations_json) as unknown,
        claims: JSON.parse(row.claims_json) as unknown,
      },
      ownerId,
    );
    if (!snapshot) throw new Error('Malformed reminder recovery data');
    return { snapshot, raw: row };
  } catch (error) {
    throw new Error('Unable to read valid reminder recovery data', { cause: error });
  }
}

function claimsPrefix(
  current: ReminderRecoverySnapshot['claims'],
  target: ReminderRecoverySnapshot['claims'],
  allowUnresolvedProgress: boolean,
): boolean {
  return (
    current.length <= target.length &&
    current.every((item, index) => {
      const other = target[index];
      return (
        other !== undefined &&
        item.occurrenceId === other.occurrenceId &&
        item.generation === other.generation &&
        item.occurrenceJson === other.occurrenceJson &&
        item.claimedAt === other.claimedAt &&
        (item.outcome === other.outcome ||
          (allowUnresolvedProgress && item.outcome === null && other.outcome !== null)) &&
        (item.outcome === null || item.recordedAt === other.recordedAt)
      );
    })
  );
}

function validateSnapshot(value: unknown, ownerId: string): ReminderRecoverySnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const snapshot = value as ReminderRecoverySnapshot;
  if (!Array.isArray(snapshot.mutations) || !Array.isArray(snapshot.claims)) return null;
  try {
    if (utf8Bytes(JSON.stringify(snapshot)) > MAX_BYTES) return null;
  } catch {
    return null;
  }
  const { settings, mutations, claims } = snapshot;
  if (settings === null) return mutations.length || claims.length ? null : snapshot;
  if (
    !settings ||
    !Number.isInteger(settings.version) ||
    settings.version < 1 ||
    mutations.length !== settings.version ||
    !validSettings(settings.json, ownerId)
  )
    return null;
  const mutationKeys = new Set<string>();
  const mutationVersions = new Set<number>();
  for (const item of mutations) {
    if (
      !item ||
      typeof item.commandId !== 'string' ||
      item.commandId.length === 0 ||
      !Number.isInteger(item.version) ||
      item.version < 1 ||
      item.version > settings.version ||
      mutationKeys.has(item.commandId) ||
      mutationVersions.has(item.version)
    )
      return null;
    mutationKeys.add(item.commandId);
    mutationVersions.add(item.version);
  }
  const claimKeys = new Set<string>();
  for (const item of claims) {
    if (
      !item ||
      typeof item.occurrenceId !== 'string' ||
      item.occurrenceId.length === 0 ||
      !Number.isInteger(item.generation) ||
      item.generation < 1 ||
      !isUtcInstant(item.claimedAt) ||
      (item.outcome !== null && item.outcome !== 'sent' && item.outcome !== 'unknown') ||
      (item.outcome === null ? item.recordedAt !== null : !sqliteTimestamp(item.recordedAt))
    )
      return null;
    const occurrence = parseRecoveryJson(item.occurrenceJson);
    if (!validOccurrence(occurrence, ownerId) || occurrence.id !== item.occurrenceId) return null;
    const key = `${item.occurrenceId}\0${item.generation}`;
    if (claimKeys.has(key)) return null;
    claimKeys.add(key);
  }
  return snapshot;
}

/** Reconcile only a strictly older compatible target, preserving all runtime versions and final outcomes. */
export async function reconcileReminderRecovery(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  ownerId: string,
  source: unknown,
): Promise<'applied' | 'already-current' | 'conflict'> {
  const snapshot = validateSnapshot(source, ownerId);
  if (!snapshot || !ownerId) return 'conflict';
  const { snapshot: current, raw } = await readReminderRecoveryState(db, ownerId);
  const { settings, mutations, claims } = snapshot;
  if (!settings) return current.settings ? 'conflict' : 'already-current';
  const currentVersion = current.settings?.version ?? 0;
  if (
    currentVersion > settings.version ||
    (currentVersion === settings.version && current.settings?.json !== settings.json)
  )
    return 'conflict';
  const sourceMutations = new Map(mutations.map(({ commandId, version }) => [commandId, version]));
  const mutationsMatch = (history: ReminderRecoverySnapshot['mutations']) =>
    history.every(({ commandId, version }) => sourceMutations.get(commandId) === version);
  const isCurrent = (state: ReminderRecoverySnapshot) =>
    state.settings?.version === settings.version &&
    state.settings.json === settings.json &&
    state.mutations.length === mutations.length &&
    mutationsMatch(state.mutations) &&
    state.claims.length === claims.length &&
    claimsPrefix(state.claims, claims, false);
  if (isCurrent(current)) return 'already-current';
  if (!mutationsMatch(current.mutations) || !claimsPrefix(current.claims, claims, true)) return 'conflict';

  const mutationJson = JSON.stringify(mutations.map(({ commandId, version }) => ({ commandId, version })));
  const claimJson = JSON.stringify(
    claims.map((item) => ({
      occurrenceId: item.occurrenceId,
      generation: item.generation,
      occurrenceJson: item.occurrenceJson,
      claimedAt: item.claimedAt,
      outcome: item.outcome,
      recordedAt: item.recordedAt,
    })),
  );
  const statements = [
    db
      .prepare(
        `SELECT CASE WHEN COALESCE(version,0)=CAST(? AS INTEGER)
          AND COALESCE(settings_json,'')=? AND mutations_json=? AND claims_json=?
          THEN 1 ELSE json('stale reminder recovery target') END
         FROM (${RECOVERY_SNAPSHOT_SQL})`,
      )
      .bind(
        raw.version ?? 0,
        raw.settings_json ?? '',
        raw.mutations_json,
        raw.claims_json,
        ownerId,
        ownerId,
        ownerId,
      ),
  ];
  if (currentVersion < settings.version) {
    statements.push(
      db
        .prepare(`INSERT INTO reminder_settings(owner_id,version,settings_json) VALUES (?,?,?)
      ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version, settings_json=excluded.settings_json
      WHERE reminder_settings.version=? AND reminder_settings.settings_json=?`)
        .bind(ownerId, settings.version, settings.json, currentVersion, current.settings?.json ?? ''),
    );
  }
  const guard = 'EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=? AND version=? AND settings_json=?)';
  const guardBindings = [ownerId, settings.version, settings.json];
  statements.push(
    db
      .prepare(
        `INSERT INTO reminder_mutations(owner_id,command_id,result_version)
     SELECT ?,json_extract(value,'$.commandId'),json_extract(value,'$.version') FROM json_each(?)
     WHERE ${guard} ORDER BY CAST(key AS INTEGER) ON CONFLICT(owner_id,command_id) DO NOTHING`,
      )
      .bind(ownerId, mutationJson, ...guardBindings),
  );
  statements.push(
    db
      .prepare(
        `INSERT INTO reminder_claims(owner_id,occurrence_id,generation,occurrence_json,claimed_at,outcome,recorded_at)
     SELECT ?,json_extract(value,'$.occurrenceId'),json_extract(value,'$.generation'),json_extract(value,'$.occurrenceJson'),json_extract(value,'$.claimedAt'),json_extract(value,'$.outcome'),json_extract(value,'$.recordedAt') FROM json_each(?)
     WHERE ${guard} ORDER BY CAST(key AS INTEGER)
     ON CONFLICT(owner_id,occurrence_id,generation) DO UPDATE SET outcome=excluded.outcome, recorded_at=excluded.recorded_at
     WHERE reminder_claims.outcome IS NULL AND excluded.outcome IS NOT NULL
       AND reminder_claims.occurrence_json=excluded.occurrence_json AND reminder_claims.claimed_at=excluded.claimed_at`,
      )
      .bind(ownerId, claimJson, ...guardBindings),
  );
  try {
    const results = await db.batch(statements);
    if (results.some((result) => result.success !== true)) return 'conflict';
  } catch {
    return 'conflict';
  }
  return isCurrent(await readReminderRecovery(db, ownerId)) ? 'applied' : 'conflict';
}
