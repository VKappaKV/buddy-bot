import { Schema } from 'effect';
import { isCalendarDay } from '../calendar.ts';
/** Pure goal-domain operations. Callers supply stable IDs and timestamps. */

const nonBlank = Schema.String.check(Schema.makeFilter((value) => value.trim().length > 0));
const calendarDay = Schema.String.check(Schema.makeFilter(isCalendarDay));

const goalWindow = Schema.Struct({
  cadence: Schema.Literals(['daily', 'weekly', 'monthly']),
  label: nonBlank,
  startDay: calendarDay,
  endDay: calendarDay,
}).check(Schema.makeFilter((window) => window.startDay <= window.endDay));
export type GoalWindow = typeof goalWindow.Type;

const goalProgress = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('qualitative'), note: nonBlank }),
  Schema.Struct({
    kind: Schema.Literal('numeric'),
    value: Schema.Finite,
    target: Schema.Finite.check(Schema.isGreaterThan(0)),
    unit: nonBlank,
  }),
]);
export type GoalProgress = typeof goalProgress.Type;

const correction = Schema.Struct({
  criterion: Schema.optional(nonBlank),
  description: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  window: Schema.optional(goalWindow),
  progress: Schema.optional(goalProgress),
});
export type GoalCorrection = typeof correction.Type;

const eventFields = { at: nonBlank, by: nonBlank };
const goalEvent = Schema.Union([
  Schema.Struct({ ...eventFields, type: Schema.Literals(['created', 'completed', 'deleted']) }),
  Schema.Struct({
    ...eventFields,
    type: Schema.Literal('corrected'),
    changes: correction,
    previous: Schema.optionalKey(correction),
  }),
  Schema.Struct({ ...eventFields, type: Schema.Literal('renamed'), from: nonBlank, to: nonBlank }),
]);
export type GoalEvent = typeof goalEvent.Type;

const goalFields = {
  id: nonBlank,
  ownerId: nonBlank,
  title: nonBlank,
  criterion: nonBlank,
  description: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  window: goalWindow,
  progress: goalProgress,
  createdAt: nonBlank,
  history: Schema.Array(goalEvent),
};

export const GoalSchema = Schema.Union([
  Schema.Struct({
    ...goalFields,
    status: Schema.Literal('active'),
    completedAt: Schema.optionalKey(Schema.Never),
    deletedAt: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({
    ...goalFields,
    status: Schema.Literal('completed'),
    completedAt: nonBlank,
    deletedAt: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({
    ...goalFields,
    status: Schema.Literal('deleted'),
    completedAt: Schema.optionalKey(nonBlank),
    deletedAt: nonBlank,
  }),
]);
export type Goal = typeof GoalSchema.Type;

export type GoalResult =
  | { ok: true; goal: Goal }
  | { ok: false; reason: 'not-owner' | 'inactive' | 'invalid' };

export const validGoalWindow = Schema.is(goalWindow);
export const validGoalProgress = Schema.is(goalProgress);

export function createGoal(input: {
  id: string;
  ownerId: string;
  actorId: string;
  title: string;
  criterion: string;
  description?: string;
  projectId?: string;
  window: GoalWindow;
  progress: GoalProgress;
  at: string;
}): GoalResult {
  if (!input.id.trim() || !input.ownerId.trim() || input.actorId !== input.ownerId)
    return { ok: false, reason: 'not-owner' };
  if (
    !input.title.trim() ||
    !input.criterion.trim() ||
    !input.at.trim() ||
    !validGoalWindow(input.window) ||
    !validGoalProgress(input.progress)
  ) {
    return { ok: false, reason: 'invalid' };
  }
  return {
    ok: true,
    goal: {
      id: input.id,
      ownerId: input.ownerId,
      title: input.title.trim(),
      criterion: input.criterion.trim(),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      window: input.window,
      progress: input.progress,
      status: 'active',
      createdAt: input.at,
      history: [{ type: 'created', at: input.at, by: input.actorId }],
    },
  };
}

function canChange(goal: Goal, actorId: string): GoalResult | undefined {
  if (actorId !== goal.ownerId) return { ok: false, reason: 'not-owner' };
  if (goal.status !== 'active') return { ok: false, reason: 'inactive' };
}

function recordChange(goal: Goal, event: GoalEvent): GoalResult {
  return { ok: true, goal: { ...goal, history: [...goal.history, event] } };
}

export function correctGoal(goal: Goal, actorId: string, at: string, changes: GoalCorrection): GoalResult {
  const denied = canChange(goal, actorId);
  if (denied) return denied;
  if (
    !at.trim() ||
    Object.keys(changes).length === 0 ||
    (changes.criterion !== undefined && !changes.criterion.trim()) ||
    (changes.window && !validGoalWindow(changes.window)) ||
    (changes.progress && !validGoalProgress(changes.progress))
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const previous = Object.fromEntries(
    Object.keys(changes).map((key) => [key, goal[key as keyof GoalCorrection]]),
  ) as GoalCorrection;
  return recordChange({ ...goal, ...changes }, { type: 'corrected', at, by: actorId, changes, previous });
}

export function renameGoal(goal: Goal, actorId: string, at: string, title: string): GoalResult {
  const denied = canChange(goal, actorId);
  if (denied) return denied;
  const name = title.trim();
  if (!name || !at.trim()) return { ok: false, reason: 'invalid' };
  return recordChange(
    { ...goal, title: name },
    { type: 'renamed', at, by: actorId, from: goal.title, to: name },
  );
}

/** Completion is only recorded by this explicit owner action; evidence/progress never completes a goal. */
export function completeGoal(goal: Goal, actorId: string, at: string): GoalResult {
  if (actorId !== goal.ownerId) return { ok: false, reason: 'not-owner' };
  if (goal.status !== 'active') return { ok: false, reason: 'inactive' };
  if (!at.trim()) return { ok: false, reason: 'invalid' };
  return recordChange(
    { ...goal, status: 'completed', completedAt: at },
    { type: 'completed', at, by: actorId },
  );
}

/** Soft deletion retains the goal and its history for durable audit/history views. */
export function deleteGoal(goal: Goal, actorId: string, at: string): GoalResult {
  if (actorId !== goal.ownerId) return { ok: false, reason: 'not-owner' };
  if (goal.status === 'deleted') return { ok: false, reason: 'inactive' };
  if (!at.trim()) return { ok: false, reason: 'invalid' };
  return recordChange({ ...goal, status: 'deleted', deletedAt: at }, { type: 'deleted', at, by: actorId });
}

export type ProjectChoice = { id: string; label: string };
export type ProjectResolution =
  | { status: 'resolved'; projectId: string }
  | { status: 'choose'; choices: ProjectChoice[] }
  | { status: 'not-found' };

/** Never picks the first of multiple label matches; the caller must supply the chosen stable ID. */
export function resolveProjectLabel(
  label: string,
  projects: readonly ProjectChoice[],
  chosenProjectId?: string,
): ProjectResolution {
  const matches = projects.filter(
    (project) => normalizeProjectLabel(project.label) === normalizeProjectLabel(label),
  );
  if (chosenProjectId !== undefined) {
    return matches.some((project) => project.id === chosenProjectId)
      ? { status: 'resolved', projectId: chosenProjectId }
      : { status: 'not-found' };
  }
  if (matches.length === 0) return { status: 'not-found' };
  if (matches.length > 1) return { status: 'choose', choices: matches };
  return { status: 'resolved', projectId: matches[0]!.id };
}

/** Stable Unicode-aware project lookup key shared with the durable project table. */
export function normalizeProjectLabel(label: string): string {
  return label.normalize('NFKC').trim().toLowerCase();
}
