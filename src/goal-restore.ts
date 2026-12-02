import { deleteGoal } from './goals.ts';
import { createGoalStore } from './goal-store.ts';

/** Minimal owner-bound deletion evidence for reconciling an older goal snapshot. */
export type GoalTombstone = { goalId: string; ownerId: string; deletedAt: string };
export type GoalTombstoneSnapshot = { records: GoalTombstone[]; incomplete: boolean };
export type GoalTombstoneOutcome =
  | { goalId: string; status: 'applied'; revision: number }
  | { goalId: string; status: 'already-deleted'; revision: number }
  | { goalId: string; status: 'missing-target' }
  | { goalId: string; status: 'invalid' }
  | { goalId: string; status: 'conflict' };

const isUtcInstant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

/** Export only deletion IDs and verified UTC times; a capped result says when it is incomplete. */
export async function readGoalTombstones(
  db: Pick<D1Database, 'prepare'>,
  ownerId: string,
  limit = 100,
): Promise<GoalTombstoneSnapshot> {
  if (!ownerId.trim() || !Number.isInteger(limit) || limit < 1) return { records: [], incomplete: true };
  const boundedLimit = Math.min(limit, 500);
  const rows = await db
    .prepare(
      "SELECT goal_id, CASE WHEN json_valid(goal_json) THEN json_extract(goal_json, '$.id') END AS id, CASE WHEN json_valid(goal_json) THEN json_type(goal_json, '$.id') END AS id_type, CASE WHEN json_valid(goal_json) THEN json_extract(goal_json, '$.ownerId') END AS owner_id_json, CASE WHEN json_valid(goal_json) THEN json_type(goal_json, '$.ownerId') END AS owner_id_type, CASE WHEN json_valid(goal_json) THEN json_extract(goal_json, '$.status') END AS status, CASE WHEN json_valid(goal_json) THEN json_type(goal_json, '$.status') END AS status_type, CASE WHEN json_valid(goal_json) THEN json_extract(goal_json, '$.deletedAt') END AS deleted_at, CASE WHEN json_valid(goal_json) THEN json_type(goal_json, '$.deletedAt') END AS deleted_at_type FROM goals WHERE owner_id=? AND (CASE WHEN json_valid(goal_json) THEN json_extract(goal_json, '$.status')='deleted' ELSE 1 END) ORDER BY goal_id LIMIT ?",
    )
    .bind(ownerId, boundedLimit + 1)
    .all<{
      goal_id: string;
      id: unknown;
      id_type: string | null;
      owner_id_json: unknown;
      owner_id_type: string | null;
      status: unknown;
      status_type: string | null;
      deleted_at: unknown;
      deleted_at_type: string | null;
    }>();
  const selected = rows.results ?? [];
  const records: GoalTombstone[] = [];
  let incomplete = selected.length > boundedLimit;
  for (const row of selected.slice(0, boundedLimit)) {
    if (
      row.id_type === 'text' &&
      row.id === row.goal_id &&
      row.owner_id_type === 'text' &&
      row.owner_id_json === ownerId &&
      row.status_type === 'text' &&
      row.status === 'deleted' &&
      row.deleted_at_type === 'text' &&
      isUtcInstant(row.deleted_at)
    ) {
      records.push({ goalId: row.goal_id, ownerId, deletedAt: row.deleted_at });
    } else {
      incomplete = true;
    }
  }
  return { records, incomplete };
}

/** Apply source tombstones to an older owner-scoped snapshot using normal goal domain/store rules. */
export async function reconcileGoalTombstones(
  db: Pick<D1Database, 'prepare' | 'batch'>,
  ownerId: string,
  records: readonly GoalTombstone[],
): Promise<GoalTombstoneOutcome[]> {
  const store = createGoalStore(db);
  const outcomes: GoalTombstoneOutcome[] = [];
  for (const record of records) {
    if (
      !ownerId.trim() ||
      !record ||
      typeof record.goalId !== 'string' ||
      !record.goalId.trim() ||
      record.ownerId !== ownerId ||
      !isUtcInstant(record.deletedAt)
    ) {
      outcomes.push({ goalId: typeof record?.goalId === 'string' ? record.goalId : '', status: 'invalid' });
      continue;
    }
    const stored = await store.read(ownerId, record.goalId);
    if (!stored || stored.goal.id !== record.goalId || stored.goal.ownerId !== ownerId) {
      outcomes.push({ goalId: record.goalId, status: 'missing-target' });
      continue;
    }
    if (stored.goal.status === 'deleted') {
      outcomes.push({ goalId: record.goalId, status: 'already-deleted', revision: stored.revision });
      continue;
    }
    const deleted = deleteGoal(stored.goal, ownerId, record.deletedAt);
    if (!deleted.ok) {
      outcomes.push({ goalId: record.goalId, status: 'invalid' });
      continue;
    }
    const result = await store.update(
      ownerId,
      record.goalId,
      stored.revision,
      deleted.goal,
      `restore-tombstone:${record.goalId}:${record.deletedAt}`,
    );
    outcomes.push(
      result.status === 'written' || result.status === 'replay'
        ? { goalId: record.goalId, status: 'applied', revision: result.revision }
        : { goalId: record.goalId, status: result.status === 'invalid' ? 'invalid' : 'conflict' },
    );
  }
  return outcomes;
}
