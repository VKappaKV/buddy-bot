import type { ReminderOccurrence, ReminderPolicy } from './reminders.ts';
import type { ReminderSettings } from './reminder-store.ts';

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
const SLOT = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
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

function exactJson(value: unknown): string | null {
  if (typeof value !== 'string' || utf8Bytes(value) > MAX_BYTES) return null;
  try {
    JSON.parse(value);
    return value;
  } catch {
    return null;
  }
}

function sqliteTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return false;
  const parsed = Date.parse(`${value.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19).replace('T', ' ') === value;
}

function utcInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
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
    SLOT.test(item.slot) &&
    utcInstant(item.instant)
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
    !Array.isArray(policy.slots)
  )
    return false;
  if (
    policy.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
    new Set(policy.weekdays).size !== policy.weekdays.length ||
    policy.slots.some((slot) => typeof slot !== 'string' || !SLOT.test(slot)) ||
    new Set(policy.slots).size !== policy.slots.length
  )
    return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: policy.timeZone });
    return true;
  } catch {
    return false;
  }
}

function validSettings(json: string, ownerId: string): boolean {
  try {
    const settings = JSON.parse(json) as ReminderSettings;
    if (
      !settings ||
      typeof settings !== 'object' ||
      !validPolicy(settings.policy, ownerId) ||
      typeof settings.paused !== 'boolean'
    )
      return false;
    if (
      settings.todayOverride &&
      (!/^\d{4}-\d\d-\d\d$/.test(settings.todayOverride.localDate) ||
        !Array.isArray(settings.todayOverride.slots) ||
        settings.todayOverride.slots.some((slot) => !SLOT.test(slot)) ||
        new Set(settings.todayOverride.slots).size !== settings.todayOverride.slots.length)
    )
      return false;
    const deferreds = [...(settings.deferreds ?? []), ...(settings.deferred ? [settings.deferred] : [])];
    const keys = new Set<string>();
    for (const deferred of deferreds) {
      if (
        !deferred ||
        !validOccurrence(deferred.occurrence, ownerId) ||
        !utcInstant(deferred.dueAt) ||
        !Number.isInteger(deferred.generation) ||
        deferred.generation < 1
      )
        return false;
      const key = `${deferred.occurrence.id}\0${deferred.generation}`;
      if (keys.has(key)) continue;
      keys.add(key);
    }
    return true;
  } catch {
    return false;
  }
}

/** Read the complete bounded recovery state for one owner from a single SQLite read snapshot. */
export async function readReminderRecovery(
  db: Pick<D1Database, 'prepare'>,
  ownerId: string,
): Promise<ReminderRecoverySnapshot> {
  return (await readReminderRecoveryState(db, ownerId)).snapshot;
}

type RecoveryRead = {
  snapshot: ReminderRecoverySnapshot;
  raw: { version: number | null; settingsJson: string | null; mutationsJson: string; claimsJson: string };
};

async function readReminderRecoveryState(
  db: Pick<D1Database, 'prepare'>,
  ownerId: string,
): Promise<RecoveryRead> {
  if (!ownerId) throw new Error('Invalid reminder recovery owner');
  const row = await db.prepare(RECOVERY_SNAPSHOT_SQL).bind(ownerId, ownerId, ownerId).first<{
    version: number | null;
    settings_json: string | null;
    mutations_json: string;
    claims_json: string;
  }>();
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
    const mutations = JSON.parse(row.mutations_json) as ReminderRecoverySnapshot['mutations'];
    const claims = JSON.parse(row.claims_json) as ReminderRecoverySnapshot['claims'];
    if (!Array.isArray(mutations) || !Array.isArray(claims))
      throw new Error('Incomplete reminder recovery arrays');
    if (row.settings_json === null && (mutations.length > 0 || claims.length > 0))
      throw new Error('Reminder recovery rows without settings');
    if (row.settings_json !== null && (!Number.isInteger(row.version) || row.version! < 1))
      throw new Error('Incomplete reminder recovery settings');
    const parsed: ReminderRecoverySnapshot = {
      settings: row.settings_json === null ? null : { version: row.version!, json: row.settings_json },
      mutations,
      claims,
    };
    if (validateSnapshot(parsed, ownerId) === null) throw new Error('Malformed reminder recovery data');
    return {
      snapshot: parsed,
      raw: {
        version: row.version,
        settingsJson: row.settings_json,
        mutationsJson: row.mutations_json,
        claimsJson: row.claims_json,
      },
    };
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

type ValidSnapshot = ReminderRecoverySnapshot;
function validateSnapshot(value: unknown, ownerId: string): ValidSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const snapshot = value as ReminderRecoverySnapshot;
  if (!Array.isArray(snapshot.mutations) || !Array.isArray(snapshot.claims)) return null;
  try {
    if (utf8Bytes(JSON.stringify(snapshot)) > MAX_BYTES) return null;
  } catch {
    return null;
  }
  if (
    snapshot.settings !== null &&
    (!snapshot.settings ||
      !Number.isInteger(snapshot.settings.version) ||
      snapshot.settings.version < 1 ||
      exactJson(snapshot.settings.json) === null ||
      !validSettings(snapshot.settings.json, ownerId))
  )
    return null;
  const mutationKeys = new Set<string>();
  const mutationVersions = new Set<number>();
  for (const item of snapshot.mutations) {
    if (
      !item ||
      typeof item.commandId !== 'string' ||
      item.commandId.length === 0 ||
      !Number.isInteger(item.version) ||
      item.version < 1 ||
      mutationKeys.has(item.commandId) ||
      mutationVersions.has(item.version)
    )
      return null;
    mutationKeys.add(item.commandId);
    mutationVersions.add(item.version);
  }
  let highestMutationVersion = 0;
  for (const version of mutationVersions) highestMutationVersion = Math.max(highestMutationVersion, version);
  if (
    snapshot.settings &&
    (highestMutationVersion !== snapshot.settings.version ||
      mutationVersions.size !== snapshot.settings.version)
  )
    return null;
  if (!snapshot.settings && (mutationVersions.size !== 0 || snapshot.claims.length !== 0)) return null;
  const claimKeys = new Set<string>();
  for (const item of snapshot.claims) {
    if (
      !item ||
      typeof item.occurrenceId !== 'string' ||
      item.occurrenceId.length === 0 ||
      !Number.isInteger(item.generation) ||
      item.generation < 1 ||
      exactJson(item.occurrenceJson) === null ||
      !utcInstant(item.claimedAt) ||
      (item.outcome !== null && item.outcome !== 'sent' && item.outcome !== 'unknown') ||
      (item.outcome === null ? item.recordedAt !== null : !sqliteTimestamp(item.recordedAt))
    )
      return null;
    let occurrence: unknown;
    try {
      occurrence = JSON.parse(item.occurrenceJson);
    } catch {
      return null;
    }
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
  const currentRead = await readReminderRecoveryState(db, ownerId);
  const current = currentRead.snapshot;
  if (
    current.settings === null &&
    current.mutations.length === 0 &&
    current.claims.length === 0 &&
    snapshot.settings === null &&
    snapshot.mutations.length === 0 &&
    snapshot.claims.length === 0
  )
    return 'already-current';
  const sourceVersion = snapshot.settings?.version ?? 0;
  const currentVersion = current.settings?.version ?? 0;
  if (currentVersion > sourceVersion) return 'conflict';
  if (
    current.settings &&
    snapshot.settings &&
    current.settings.version === snapshot.settings.version &&
    current.settings.json !== snapshot.settings.json
  )
    return 'conflict';
  if (current.settings && !snapshot.settings) return 'conflict';
  const sourceMutations = new Map(snapshot.mutations.map((item) => [item.commandId, item.version]));
  if (
    current.settings?.version === snapshot.settings?.version &&
    current.settings?.json === snapshot.settings?.json &&
    current.mutations.length === snapshot.mutations.length &&
    current.mutations.every((item) => sourceMutations.get(item.commandId) === item.version) &&
    current.claims.length === snapshot.claims.length &&
    claimsPrefix(current.claims, snapshot.claims, false)
  )
    return 'already-current';
  for (const item of current.mutations)
    if (sourceMutations.get(item.commandId) !== item.version) return 'conflict';
  if (!claimsPrefix(current.claims, snapshot.claims, true)) return 'conflict';
  const mutations = snapshot.mutations.map((item) => ({ commandId: item.commandId, version: item.version }));
  const claims = snapshot.claims.map((item) => ({
    occurrenceId: item.occurrenceId,
    generation: item.generation,
    occurrenceJson: item.occurrenceJson,
    claimedAt: item.claimedAt,
    outcome: item.outcome,
    recordedAt: item.recordedAt,
  }));
  const statements: D1PreparedStatement[] = [];
  const raw = currentRead.raw;
  statements.push(
    db
      .prepare(
        `SELECT CASE WHEN COALESCE(version,0)=CAST(? AS INTEGER)
          AND COALESCE(settings_json,'')=? AND mutations_json=? AND claims_json=?
          THEN 1 ELSE json('stale reminder recovery target') END
         FROM (${RECOVERY_SNAPSHOT_SQL})`,
      )
      .bind(
        raw.version ?? 0,
        raw.settingsJson ?? '',
        raw.mutationsJson,
        raw.claimsJson,
        ownerId,
        ownerId,
        ownerId,
      ),
  );
  if (snapshot.settings && (!current.settings || current.settings.version < snapshot.settings.version)) {
    if (!current.settings) {
      statements.push(
        db
          .prepare(
            'INSERT INTO reminder_settings(owner_id,version,settings_json) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=?)',
          )
          .bind(ownerId, snapshot.settings.version, snapshot.settings.json, ownerId),
      );
    } else {
      statements.push(
        db
          .prepare(
            'UPDATE reminder_settings SET version=?, settings_json=? WHERE owner_id=? AND version=? AND settings_json=?',
          )
          .bind(
            snapshot.settings.version,
            snapshot.settings.json,
            ownerId,
            current.settings.version,
            current.settings.json,
          ),
      );
    }
  }
  const expectedVersion = snapshot.settings?.version ?? null;
  const expectedJson = snapshot.settings?.json ?? null;
  const guard =
    expectedVersion === null
      ? 'NOT EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=?)'
      : 'EXISTS (SELECT 1 FROM reminder_settings WHERE owner_id=? AND version=? AND settings_json=?)';
  const guardBindings = expectedVersion === null ? [ownerId] : [ownerId, expectedVersion, expectedJson];
  statements.push(
    db
      .prepare(
        `INSERT INTO reminder_mutations(owner_id,command_id,result_version)
     SELECT ?,json_extract(value,'$.commandId'),json_extract(value,'$.version') FROM json_each(?)
     WHERE ${guard} ORDER BY CAST(key AS INTEGER) ON CONFLICT(owner_id,command_id) DO NOTHING`,
      )
      .bind(ownerId, JSON.stringify(mutations), ...guardBindings),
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
      .bind(ownerId, JSON.stringify(claims), ...guardBindings),
  );
  try {
    const results = await db.batch(statements);
    if (results.some((result) => result.success !== true)) return 'conflict';
  } catch {
    return 'conflict';
  }
  const after = await readReminderRecovery(db, ownerId);
  return after.settings?.version === snapshot.settings?.version &&
    after.settings?.json === snapshot.settings?.json &&
    after.mutations.length === snapshot.mutations.length &&
    after.mutations.every((item) => sourceMutations.get(item.commandId) === item.version) &&
    after.claims.length === snapshot.claims.length &&
    claimsPrefix(after.claims, snapshot.claims, false)
    ? 'applied'
    : 'conflict';
}
