import { Option, Schema } from 'effect';
import { GoalSchema, type Goal } from './model.ts';

export type StoredGoal = { goal: Goal; revision: number };
export type GoalWriteResult =
  | { status: 'written'; revision: number }
  | { status: 'replay'; revision: number }
  | { status: 'conflict' }
  | { status: 'invalid' };

export type GoalStore = {
  read(ownerId: string, goalId: string): Promise<StoredGoal | null>;
  mutation(ownerId: string, goalId: string, commandId: string): Promise<number | null>;
  list(ownerId: string, limit: number): Promise<StoredGoal[]>;
  create(ownerId: string, goal: Goal, commandId: string): Promise<GoalWriteResult>;
  update(
    ownerId: string,
    goalId: string,
    expectedRevision: number,
    goal: Goal,
    commandId: string,
  ): Promise<GoalWriteResult>;
};

type GoalRow = { goal_id: string; goal_json: string; revision: number };
const decodeGoal = Schema.decodeUnknownOption(Schema.fromJsonString(GoalSchema));
const isGoal = Schema.is(GoalSchema);

function decode(row: GoalRow, ownerId: string): StoredGoal | null {
  const parsed = decodeGoal(row.goal_json);
  if (Option.isNone(parsed) || !Number.isSafeInteger(row.revision) || row.revision < 1) return null;
  const goal = parsed.value;
  return goal.ownerId === ownerId && goal.id === row.goal_id ? { goal, revision: row.revision } : null;
}

/** Durable D1 storage for owner-scoped goals. All writes retain canonical history in goal_json. */
export function createGoalStore(db: Pick<D1Database, 'prepare' | 'batch'>): GoalStore {
  const mutation: GoalStore['mutation'] = (ownerId, goalId, commandId) =>
    db
      .prepare('SELECT result_revision FROM goal_mutations WHERE owner_id=? AND goal_id=? AND command_id=?')
      .bind(ownerId, goalId, commandId)
      .first<number>('result_revision');
  const replayOrConflict = async (
    ownerId: string,
    goalId: string,
    commandId: string,
  ): Promise<GoalWriteResult> => {
    const revision = await mutation(ownerId, goalId, commandId);
    return revision === null ? { status: 'conflict' } : { status: 'replay', revision };
  };
  return {
    async read(ownerId, goalId) {
      const row = await db
        .prepare('SELECT goal_id, goal_json, revision FROM goals WHERE owner_id=? AND goal_id=?')
        .bind(ownerId, goalId)
        .first<GoalRow>();
      return row ? decode(row, ownerId) : null;
    },

    mutation,

    async list(ownerId, limit) {
      if (!Number.isInteger(limit) || limit < 1) return [];
      const boundedLimit = Math.min(limit, 100);
      const result = await db
        .prepare(
          "SELECT goal_id, goal_json, revision FROM goals WHERE owner_id=? AND json_extract(goal_json, '$.status') <> 'deleted' ORDER BY updated_at DESC, goal_id LIMIT ?",
        )
        .bind(ownerId, boundedLimit)
        .all<GoalRow>();
      return (result.results ?? []).flatMap((row) => {
        const stored = decode(row, ownerId);
        return stored ? [stored] : [];
      });
    },

    async create(ownerId, goal, commandId) {
      if (!ownerId || !commandId || !isGoal(goal) || goal.ownerId !== ownerId) return { status: 'invalid' };
      const encoded = JSON.stringify(goal);
      const writes = await db.batch([
        db
          .prepare(
            'INSERT INTO goals (owner_id, goal_id, revision, goal_json, updated_at, create_command_id) VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT(owner_id, goal_id) DO NOTHING',
          )
          .bind(ownerId, goal.id, encoded, goal.createdAt, commandId),
        db
          .prepare(
            'INSERT INTO goal_mutations (owner_id, goal_id, command_id, result_revision) SELECT ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM goals WHERE owner_id=? AND goal_id=? AND revision=1 AND create_command_id=?) ON CONFLICT(owner_id, goal_id, command_id) DO NOTHING',
          )
          .bind(ownerId, goal.id, commandId, ownerId, goal.id, commandId),
      ]);
      if ((writes[0]?.meta?.changes ?? 0) > 0 && (writes[1]?.meta?.changes ?? 0) > 0) {
        return { status: 'written', revision: 1 };
      }
      return replayOrConflict(ownerId, goal.id, commandId);
    },

    async update(ownerId, goalId, expectedRevision, goal, commandId) {
      if (
        !ownerId ||
        !goalId ||
        !commandId ||
        !Number.isInteger(expectedRevision) ||
        expectedRevision < 1 ||
        !isGoal(goal) ||
        goal.ownerId !== ownerId ||
        goal.id !== goalId
      )
        return { status: 'invalid' };
      const nextRevision = expectedRevision + 1;
      const encoded = JSON.stringify(goal);
      const writes = await db.batch([
        db
          .prepare(
            "INSERT INTO goal_mutations (owner_id, goal_id, command_id, result_revision) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM goals WHERE owner_id=? AND goal_id=? AND revision=? AND json_extract(goal_json, '$.status') <> 'deleted') ON CONFLICT(owner_id, goal_id, command_id) DO NOTHING",
          )
          .bind(ownerId, goalId, commandId, nextRevision, ownerId, goalId, expectedRevision),
        db
          .prepare(
            'UPDATE goals SET revision=?, goal_json=?, updated_at=? WHERE owner_id=? AND goal_id=? AND revision=? AND EXISTS (SELECT 1 FROM goal_mutations WHERE owner_id=? AND goal_id=? AND command_id=? AND result_revision=?)',
          )
          .bind(
            nextRevision,
            encoded,
            goal.history[goal.history.length - 1]?.at ?? goal.createdAt,
            ownerId,
            goalId,
            expectedRevision,
            ownerId,
            goalId,
            commandId,
            nextRevision,
          ),
      ]);
      if ((writes[1]?.meta?.changes ?? 0) > 0) return { status: 'written', revision: nextRevision };
      return replayOrConflict(ownerId, goalId, commandId);
    },
  };
}
