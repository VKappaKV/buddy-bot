import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  completeGoal,
  createGoal,
  correctGoal,
  deleteGoal,
  renameGoal,
  resolveProjectLabel,
  type Goal,
} from '../../src/goal/model.ts';

const base: Parameters<typeof createGoal>[0] = {
  id: 'goal-1',
  ownerId: 'owner-1',
  actorId: 'owner-1',
  title: 'Read more',
  criterion: 'Finish one book',
  window: {
    cadence: 'monthly',
    label: 'December 2026',
    startDay: '2026-12-01',
    endDay: '2026-12-31',
  },
  progress: { kind: 'qualitative', note: 'Started a novel' },
  at: '2026-12-01T10:00:00Z',
};

function goal(overrides: Partial<typeof base> = {}): Goal {
  const result = createGoal({ ...base, ...overrides });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('test goal must be valid');
  return result.goal;
}

test('accepts qualitative notes and numeric progress without deriving a percentage', () => {
  assert.equal(goal().progress.kind, 'qualitative');
  const numeric = goal({ progress: { kind: 'numeric', value: 1, target: 1, unit: 'book' } });
  assert.deepEqual(numeric.progress, { kind: 'numeric', value: 1, target: 1, unit: 'book' });
  assert.equal(numeric.status, 'active');
});

test('validates and retains a separate success criterion in correction history', () => {
  assert.equal(createGoal({ ...base, criterion: '   ' }).ok, false);
  const corrected = correctGoal(goal(), 'owner-1', '2026-12-02T10:00:00Z', { criterion: 'Finish two books' });
  assert.equal(corrected.ok, true);
  if (!corrected.ok) return;
  assert.equal(corrected.goal.criterion, 'Finish two books');
  assert.deepEqual(corrected.goal.history.at(-1), {
    type: 'corrected',
    at: '2026-12-02T10:00:00Z',
    by: 'owner-1',
    changes: { criterion: 'Finish two books' },
    previous: { criterion: 'Finish one book' },
  });
  assert.equal(correctGoal(corrected.goal, 'owner-1', '2026-12-02T11:00:00Z', { criterion: ' ' }).ok, false);
});

test('renames with a retained from/to event', () => {
  const renamed = renameGoal(goal(), 'owner-1', '2026-12-02T10:00:00Z', 'Read two books');
  assert.equal(renamed.ok, true);
  if (!renamed.ok) return;
  assert.equal(renamed.goal.title, 'Read two books');
  assert.deepEqual(renamed.goal.history.at(-1), {
    type: 'renamed',
    at: '2026-12-02T10:00:00Z',
    by: 'owner-1',
    from: 'Read more',
    to: 'Read two books',
  });
});

test('requires explicit completion even when numeric progress reaches its target', () => {
  const reached = goal({ progress: { kind: 'numeric', value: 1, target: 1, unit: 'book' } });
  assert.equal(reached.status, 'active');
  const completed = completeGoal(reached, 'owner-1', '2026-12-03T10:00:00Z');
  assert.equal(completed.ok, true);
  if (!completed.ok) return;
  assert.equal(completed.goal.status, 'completed');
  assert.deepEqual(completed.goal.history.at(-1), {
    type: 'completed',
    at: '2026-12-03T10:00:00Z',
    by: 'owner-1',
  });
});

test('rejects unauthorized edits and allows owner deletion after completion without losing history', () => {
  const original = goal();
  assert.deepEqual(renameGoal(original, 'other', '2026-12-02T10:00:00Z', 'Changed'), {
    ok: false,
    reason: 'not-owner',
  });
  assert.deepEqual(completeGoal(original, 'other', '2026-12-02T10:00:00Z'), {
    ok: false,
    reason: 'not-owner',
  });
  const completed = completeGoal(original, 'owner-1', '2026-12-02T10:00:00Z');
  assert.equal(completed.ok, true);
  if (!completed.ok) return;
  const deleted = deleteGoal(completed.goal, 'owner-1', '2026-12-03T10:00:00Z');
  assert.equal(deleted.ok, true);
  if (!deleted.ok) return;
  assert.equal(deleted.goal.status, 'deleted');
  assert.equal(deleted.goal.completedAt, '2026-12-02T10:00:00Z');
  assert.deepEqual(
    deleted.goal.history.map(({ type }) => type),
    ['created', 'completed', 'deleted'],
  );
  assert.deepEqual(deleteGoal(completed.goal, 'other', '2026-12-03T10:00:00Z'), {
    ok: false,
    reason: 'not-owner',
  });
});

test('asks for an explicit choice when project labels are ambiguous', () => {
  assert.deepEqual(
    resolveProjectLabel('Work', [
      { id: 'p1', label: 'Work' },
      { id: 'p2', label: 'work' },
    ]),
    {
      status: 'choose',
      choices: [
        { id: 'p1', label: 'Work' },
        { id: 'p2', label: 'work' },
      ],
    },
  );
  assert.deepEqual(
    resolveProjectLabel(
      'Work',
      [
        { id: 'p1', label: 'Work' },
        { id: 'p2', label: 'work' },
      ],
      'p2',
    ),
    { status: 'resolved', projectId: 'p2' },
  );
});

test('matches project labels after Unicode compatibility normalization', () => {
  assert.deepEqual(resolveProjectLabel('Cafe\u0301', [{ id: 'p1', label: 'Café' }]), {
    status: 'resolved',
    projectId: 'p1',
  });
});
