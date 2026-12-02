/** Pure goal-domain operations. Callers supply stable IDs and timestamps. */

export type GoalWindow = {
  cadence: 'daily' | 'weekly' | 'monthly';
  /** Human-readable period, e.g. "Monday, 1 December" or "December 2026". */
  label: string;
  startDay: string;
  endDay: string;
};

export type GoalProgress =
  | { kind: 'qualitative'; note: string }
  | { kind: 'numeric'; value: number; target: number; unit: string };

export type GoalEvent =
  | { type: 'created'; at: string; by: string }
  | { type: 'corrected'; at: string; by: string; changes: GoalCorrection; previous?: GoalCorrection }
  | { type: 'renamed'; at: string; by: string; from: string; to: string }
  | { type: 'completed'; at: string; by: string }
  | { type: 'deleted'; at: string; by: string };

export type Goal = {
  id: string;
  ownerId: string;
  title: string;
  criterion: string;
  description?: string;
  projectId?: string;
  window: GoalWindow;
  progress: GoalProgress;
  status: 'active' | 'completed' | 'deleted';
  createdAt: string;
  completedAt?: string;
  deletedAt?: string;
  history: GoalEvent[];
};

export type GoalCorrection = Partial<
  Pick<Goal, 'criterion' | 'description' | 'projectId' | 'window' | 'progress'>
>;
export type GoalResult =
  | { ok: true; goal: Goal }
  | { ok: false; reason: 'not-owner' | 'inactive' | 'invalid' };

const validDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day;
};

export function validGoalWindow(window: GoalWindow): boolean {
  return Boolean(
    window.label.trim() &&
    validDay(window.startDay) &&
    validDay(window.endDay) &&
    window.startDay <= window.endDay,
  );
}

export function validGoalProgress(progress: GoalProgress): boolean {
  if (progress.kind === 'qualitative') return Boolean(progress.note.trim());
  return (
    Number.isFinite(progress.value) &&
    Number.isFinite(progress.target) &&
    progress.target > 0 &&
    Boolean(progress.unit.trim())
  );
}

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
  return {
    ok: true,
    goal: {
      ...goal,
      ...changes,
      history: [
        ...goal.history,
        {
          type: 'corrected',
          at,
          by: actorId,
          changes,
          previous: Object.fromEntries(
            Object.keys(changes).map((key) => [key, goal[key as keyof GoalCorrection]]),
          ) as GoalCorrection,
        },
      ],
    },
  };
}

export function renameGoal(goal: Goal, actorId: string, at: string, title: string): GoalResult {
  const denied = canChange(goal, actorId);
  if (denied) return denied;
  const name = title.trim();
  if (!name || !at.trim()) return { ok: false, reason: 'invalid' };
  return {
    ok: true,
    goal: {
      ...goal,
      title: name,
      history: [...goal.history, { type: 'renamed', at, by: actorId, from: goal.title, to: name }],
    },
  };
}

/** Completion is only recorded by this explicit owner action; evidence/progress never completes a goal. */
export function completeGoal(goal: Goal, actorId: string, at: string): GoalResult {
  const denied = canChange(goal, actorId);
  if (denied) return denied;
  if (!at.trim()) return { ok: false, reason: 'invalid' };
  return {
    ok: true,
    goal: {
      ...goal,
      status: 'completed',
      completedAt: at,
      history: [...goal.history, { type: 'completed', at, by: actorId }],
    },
  };
}

/** Soft deletion retains the goal and its history for durable audit/history views. */
export function deleteGoal(goal: Goal, actorId: string, at: string): GoalResult {
  if (actorId !== goal.ownerId) return { ok: false, reason: 'not-owner' };
  if (goal.status === 'deleted') return { ok: false, reason: 'inactive' };
  if (!at.trim()) return { ok: false, reason: 'invalid' };
  return {
    ok: true,
    goal: {
      ...goal,
      status: 'deleted',
      deletedAt: at,
      history: [...goal.history, { type: 'deleted', at, by: actorId }],
    },
  };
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
